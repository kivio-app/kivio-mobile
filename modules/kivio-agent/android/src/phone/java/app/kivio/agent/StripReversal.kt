package app.kivio.agent

import org.json.JSONObject
import kotlin.math.abs

/** A planning hint only. The caller owns the lifetime of a single strip.
 * Repeated labels may describe different days. Require an actual return
 * of the native drawing origin, never an OCR match or just left/right. */
internal class StripReversal {
  private data class Position(val drawing:ScrollRegion.Drawing,val selection:Set<Int>,val labels:Set<Int>){
    fun near(other:Position)=drawing.width==other.drawing.width && drawing.height==other.drawing.height &&
      abs(drawing.x-other.drawing.x)<=maxOf(6,drawing.width/24) && selection==other.selection && labels==other.labels
  }
  private data class Move(val from:Position,val to:Position,val direction:String,val amount:ScrollAmount,val returned:Boolean)
  private var last:Move?=null
  fun clear(){last=null}

  private fun position(page:ObservedPage,node:Control):Position?{
    if(node.role!="HorizontalScrollView" || !VisibleNavigation.horizontalRead(page) ||
       page.searchFeedback==SearchFeedback.LOADING || ScreenPrivacy.shouldHideImage(page))return null
    val raw=page.nativeStrips.singleOrNull{it.key==node.key && it.bounds==node.bounds}?:return null
    val drawing=raw.drawing?.takeIf{it.reliable}?:return null
    val selected=page.nodes.filter{it.selected}.mapTo(mutableSetOf()){it.copy(id=0).hashCode()}
    return Position(drawing,selected,ScrollRegion.anchors(page,node).mapTo(mutableSetOf()){it.hashCode()})
  }

  fun observe(before:ObservedPage,node:Control,after:ObservedPage,amount:ScrollAmount){
    val previous=last
    clear()
    // Even a short stroke can coast past several labels. Compare actual
    // travel at the same setting, never a sequence of finer adjustments.
    if(amount==ScrollAmount.FINE)return
    val from=position(before,node)?:return
    val to=position(after,node)?:return
    val minimum=from.drawing.width/(if(amount==ScrollAmount.SMALL)5 else 3)
    if(from.drawing.moved(to.drawing,node.kind)!=true || from.selection!=to.selection ||
       abs(to.drawing.x-from.drawing.x)<minimum)return
    val returned=previous!=null && previous.amount==amount && previous.direction!=node.kind &&
      previous.to.near(from) && previous.from.near(to)
    last=Move(from,to,node.kind,amount,returned)
  }

  fun include(state:JSONObject,page:ObservedPage,nodes:List<Control>){
    val move=last?:return
    val current=position(page,nodes.first())?:return clear()
    if(!move.to.near(current))return clear()
    if(!move.returned)return
    val areas=state.optJSONArray("scrollAreas")?:return
    val controls=state.optJSONArray("controls")?:return
    val ids=nodes.map{it.id}
    val index=(0 until areas.length()).singleOrNull{i->
      val area=areas.getJSONObject(i)
      val group=area.getJSONArray("ids")
      area.optString("axis")=="x" && (0 until group.length()).all{group.getInt(it) in ids}
    }?:return
    val outward=if(move.direction=="left")"right" else "left"
    val short=move.amount==ScrollAmount.SMALL
    val label=if(short)"小步" else "整页"
    val next=if(short)"fine" else "small"
    val offered=(0 until controls.length()).any{i->
      val control=controls.getJSONObject(i)
      control.optInt("id") in ids && control.optString("kind")==outward && control.optBoolean("${next}Scroll")
    }
    val alternative=if(offered)"若跨过目标，可选当前 $outward 控件加 \"amount\":\"$next\" 微调后复读。"
      else "可改看详情或其他入口。"
    state.put("scrollReturn","scrollAreas 第${index+1}项${label} $outward 后 ${move.direction} 已回到近似原位。"+
      "避免重复同档往返。${alternative}若有固定指示点，只读取其标明的数据。相同刻度可能跨日。")
  }
}
