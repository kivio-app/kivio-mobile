package app.kivio.agent

import android.graphics.*
import android.view.*
import android.widget.*
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.text.style.RelativeSizeSpan
import android.text.style.SuperscriptSpan
import android.text.style.ClickableSpan
import android.text.TextPaint

// Keep the fast live text path unless we need the table renderer or an inert
// fallback for an unrecognized card. Normal code examples stay unchanged.
internal fun voiceReplyBlocks(raw:String,live:Boolean):List<ReplyBlocks.Block>{
  val blocks=ReplyBlocks.split(raw)
  if(!live || blocks.any{it is ReplyBlocks.Table || it is ReplyBlocks.Code && it.language.equals("kivio",true)})
    return blocks
  return listOf(ReplyBlocks.Text(raw))
}

// Controls from an earlier answer must not outlive their source list.
internal fun voiceDirectLink(shown:OverlayReply?,reply:OverlayReply,address:String)=
  shown===reply && reply.directSource(address)

/** Small native surface for VoiceInteractionSession. It must also work before React has booted. */
internal class VoiceReplyView(private val ui:SheetViews):ScrollView(ui.context) {
  val message=ui.label("",15,ui.ink)
  val text get()=message.text
  var save:(OverlayReply.Owner,OverlayReply.DisplayState)->Boolean={_,_->false}
  var reviewSkill:(String,(String?)->Unit)->Unit={_,done->done(null)}
  var writeSkill:(SkillTicket,org.json.JSONObject,String)->SkillTicket?={_,_,_->null}
  private var skillCard:VoiceSkillCard?=null
  fun back()=skillCard?.back()==true
  private val list=ui.column()
  private val links=OverlayLinks()
  private var displayed:OverlayReply?=null
  private var current=OverlayReply.DisplayState()
  private var canCopy=false
  private var liveTail:TextView?=null
  var extraSpace=0
    set(value){ if(field!=value){field=value;requestLayout()} }

  init{
    addView(list,LayoutParams(-1,-2))
    setPadding(ui.px(3),ui.px(4),ui.px(3),0)
    isVerticalScrollBarEnabled=true
    kivioBar(ui)
    overScrollMode=OVER_SCROLL_IF_CONTENT_SCROLLS
  }
  override fun onMeasure(widthMeasureSpec:Int,heightMeasureSpec:Int){
    // The weighted parent measures the pinned composer and actions first
    // and can pass the remaining height back in a second, exact pass.
    // Respect it. Reserving the composer again cuts off short answers.
    val mode=MeasureSpec.getMode(heightMeasureSpec)
    if(mode==MeasureSpec.EXACTLY){
      super.onMeasure(widthMeasureSpec,heightMeasureSpec)
      return
    }
    val room=if(mode==MeasureSpec.UNSPECIFIED)
      resources.displayMetrics.heightPixels else MeasureSpec.getSize(heightMeasureSpec)
    val natural=minOf(room,(resources.displayMetrics.heightPixels*.48f).toInt())
    super.onMeasure(widthMeasureSpec,MeasureSpec.makeMeasureSpec(natural,MeasureSpec.AT_MOST))
    if(extraSpace>0 && measuredHeight<room){
      val target=(measuredHeight+extraSpace).coerceAtMost(room)
      super.onMeasure(widthMeasureSpec,MeasureSpec.makeMeasureSpec(target,MeasureSpec.EXACTLY))
    }
  }
  override fun dispatchTouchEvent(event:MotionEvent):Boolean{
    if(event.actionMasked==MotionEvent.ACTION_DOWN && (canScrollVertically(-1)||canScrollVertically(1)))
      parent.requestDisallowInterceptTouchEvent(true)
    return super.dispatchTouchEvent(event)
  }
  fun clear(){
    displayed=null
    liveTail=null
    links.cancelTap()
    message.text=""
    message.setOnLongClickListener(null)
    message.isLongClickable=false
    skillCard?.close()
    skillCard=null
    list.removeAllViews()
    current=OverlayReply.DisplayState()
    save={_,_->false}
    reviewSkill={_,done->done(null)}
    writeSkill={_,_,_->null}
    canCopy=false
    scrollTo(0,0)
  }
  private fun richText(reply:OverlayReply,value:String,open:(String)->Unit):CharSequence {
    // Link spans must originate in the host's citation list, never in generated Markdown.
    val compact=reply.copy(raw=value).compact(maxOf(8000,value.length))
    val rich=SpannableStringBuilder(links.render(compact.copy(links=compact.links.filterNot{it.footnote}),ui.blue,open))
    for(link in compact.links)if(link.footnote){
      val flags=Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
      rich.setSpan(SuperscriptSpan(),link.start,link.end,flags)
      rich.setSpan(RelativeSizeSpan(.8f),link.start,link.end,flags)
      rich.setSpan(object:ClickableSpan(){
        override fun onClick(widget:View)=open(link.url)
        override fun updateDrawState(ds:TextPaint){ds.color=ui.blue;ds.isUnderlineText=false}
      },link.start,link.end,flags)
    }
    if(compact.links.isNotEmpty() || value.length>7900 || value.contains("```"))return rich
    val styled=SpannableStringBuilder()
    val inline=Regex("""\*\*([^*\n]{1,200})\*\*|`([^`\n]{1,180})`""")
    var inCode=false
    value.lineSequence().forEachIndexed{i,src->
      if(i>0)styled.append("\n")
      var line=src
      if(line.trimStart().startsWith("```")){inCode=!inCode;return@forEachIndexed}
      val heading=!inCode && Regex("""^#{1,5}\s+""").containsMatchIn(line)
      if(heading)line=line.substringAfter(' ')
      if(!inCode && (line.startsWith("- ")||line.startsWith("* ")))line="•  "+line.drop(2)
      val from=styled.length
      var consumed=0
      if(!inCode)inline.findAll(line).forEach{m->
        styled.append(line.substring(consumed,m.range.first))
        val at=styled.length
        val bold=m.groupValues[1].isNotEmpty()
        styled.append(if(bold)m.groupValues[1] else m.groupValues[2])
        styled.setSpan(if(bold)StyleSpan(Typeface.BOLD) else TypefaceSpan("monospace"),at,styled.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        consumed=m.range.last+1
      }
      styled.append(line.substring(consumed))
      if(styled.length>from && heading){
        styled.setSpan(StyleSpan(Typeface.BOLD),from,styled.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        styled.setSpan(RelativeSizeSpan(1.08f),from,styled.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }else if(inCode && styled.length>from)styled.setSpan(TypefaceSpan("monospace"),from,styled.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    return styled
  }
  fun render(reply:OverlayReply,open:(String)->Unit,copy:((String)->Unit)?)=with(ui){
    visibility=View.VISIBLE
    if(displayed==reply && canCopy==(copy!=null))return@with
    val previous=displayed
    val sameLive=previous!=null && !canCopy && copy==null
    if(sameLive && reply.stream.isNotBlank() && reply.visual!=null && liveTail!=null &&
      previous?.copy(after=reply.after)==reply){
      // Leave the active chart, pressed controls and scroll position intact.
      liveTail?.text=reply.after
      liveTail?.visibility=if(reply.after.isBlank())View.GONE else View.VISIBLE
      displayed=reply
      return@with
    }
    val continuity=reply.continuing(previous,current)
    val keepPosition=previous?.stream==reply.stream && reply.stream.isNotBlank() &&
      previous.visual!=null && previous.visual==reply.visual
    displayed=reply
    liveTail=null
    canCopy=copy!=null
    current=continuity?:reply.selected
    if(continuity!=null && reply.owner!=null && !save(reply.owner,current)){
      announceForAccessibility(ui.t("本次选择未保存","Couldn’t save this selection."))
    }
    links.cancelTap()
    skillCard?.close()
    skillCard=null
    list.removeAllViews()
    val longClick=if(copy==null)null else View.OnLongClickListener{
      links.cancelTap()
      copy(reply.copyText(current))
      true
    }
    var confirm:View?=null
    val requestOpen:(String)->Unit={address->
      if(voiceDirectLink(displayed,reply,address))open(address)
      else if(address in reply.sources && displayed===reply){
        confirm?.let{list.removeView(it)}
        val dialog=list.put(column(),top=9)
        confirm=dialog
        dialog.background=outline(Corners.CARD)
        dialog.setPadding(px(14),px(12),px(14),px(14))
        dialog.put(label(ui.t("在浏览器打开？","Open in browser?"),15,ink,true))
        dialog.put(label(address,13,secondary),top=5)
        val buttons=dialog.put(row(),top=9)
        buttons.put(chip(ui.t("取消","Cancel")){list.removeView(dialog);confirm=null},44,0,1f)
        buttons.put(chip(ui.t("打开","Open"),true){
          if(displayed===reply && confirm===dialog){
            list.removeView(dialog)
            confirm=null
            open(address)
          }
        },44,0,1f,start=8)
        dialog.post{if(displayed===reply && confirm===dialog)smoothScrollTo(0,dialog.bottom)}
      }
    }
    if(reply.messageOutcome!=null||reply.checklist.isNotEmpty()||reply.receipts.isNotEmpty()||reply.skill.isNotBlank()||reply.ticket!=null)tools(reply,requestOpen)
    var usedMessage=false
    fun addPart(value:String){
      val view=if(!usedMessage)message else label("",15)
      usedMessage=true
      view.text=richText(reply,reply.visibleProse(value),requestOpen)
      view.movementMethod=links
      view.setLineSpacing(px(5).toFloat(),1f)
      view.setPadding(px(6),px(5),px(5),px(4))
      view.setOnLongClickListener(longClick)
      view.isLongClickable=copy!=null
      list.put(view,top=if(view===message)0 else 5)
    }
    message.text=""
    var headCount=0
    var tailCount=0
    if(reply.raw.isNotBlank()){
      for(block in voiceReplyBlocks(reply.raw,copy==null))when(block){
        is ReplyBlocks.Text->addPart(block.body)
        is ReplyBlocks.Table->markdownTable(block,reply,requestOpen,longClick,"a"+headCount++)
        is ReplyBlocks.Code->codeBlock(block,copy)
      }
    }
    reply.visual?.let{v->
      val surface=list.put(column(),top=8)
      surface.background=outline(Corners.CARD)
      surface.setPadding(px(16),px(15),px(16),px(15))
      surface.setOnLongClickListener(longClick)
      surface.isLongClickable=copy!=null
      surface.put(label(v.title,16,ink,true)).isAccessibilityHeadingCompat()
      val card=VoiceDataCard(ui,surface,v,current){next->
        val owner=reply.owner
        val revised=next.copy(expanded=current.expanded,details=current.details,metrics=current.metrics)
        if(owner!=null && !save(owner,revised))false else {current=revised;true}
      }
      card.show()
      if(!sameLive && !keepPosition){
        surface.alpha=.7f;surface.translationY=px(6).toFloat()
        surface.animate().alpha(1f).translationY(0f).setDuration(200).start()
      }
    }
    if(copy==null && reply.visual!=null){
      liveTail=list.put(label(reply.after,15),top=5).apply{
        setLineSpacing(px(5).toFloat(),1f)
        setPadding(px(6),px(5),px(5),px(4))
        visibility=if(reply.after.isBlank())View.GONE else View.VISIBLE
      }
    }else if(reply.after.isNotBlank()){
      for(block in ReplyBlocks.split(reply.after))when(block){
        is ReplyBlocks.Text->addPart(block.body)
        is ReplyBlocks.Table->markdownTable(block,reply,requestOpen,longClick,"b"+tailCount++)
        is ReplyBlocks.Code->codeBlock(block,copy)
      }
    }
    val footnotes=reply.footnotes()
    if(footnotes.isNotEmpty()){
      val footer=list.put(column(),top=10)
      footer.setPadding(px(6),px(5),px(5),0)
      footer.put(label(ui.t("来源","Sources"),13,secondary,true)).isAccessibilityHeadingCompat()
      for(source in footnotes){
        footer.put(label(source.label+" ↗",14,blue)).apply{
          minimumHeight=px(44)
          gravity=Gravity.CENTER_VERTICAL
          isFocusable=true
          contentDescription=ui.t("打开来源 ","Open source ")+source.label
          setKivioClickListener{requestOpen(source.url)}
        }
      }
    }
    if(copy!=null&&reply.speed.isNotBlank()){
      list.put(label(reply.speed,12,secondary),top=2).setPadding(px(6),px(1),0,px(2))
    }
    if(!sameLive && !keepPosition)scrollTo(0,0)
  }
  private fun markdownTable(data:ReplyBlocks.Table,reply:OverlayReply,open:(String)->Unit,
      copy:View.OnLongClickListener?,id:String)=with(ui){
    val metrics=TableMetrics.columns(data.rows)
    val frame=list.put(column(),top=8)
    val scroll=frame.put(HorizontalScrollView(context))
    fun select(choice:TableMetrics.Selection?):Boolean{
      if(id.length!=2 || id[1]>'7')return true
      if(current.metrics[id]==choice)return true
      val next=current.copy(metrics=if(choice==null)current.metrics-id else current.metrics+(id to choice))
      if(reply.owner!=null && !save(reply.owner,next)){
        announceForAccessibility(ui.t("查看位置未保存","Couldn’t save the reading position."))
        return false
      }
      current=next
      return true
    }
    fun plot(column:Int,visual:MobilePresentation.Visual,index:Int=visual.focus){
      if(scroll.visibility!=View.VISIBLE || !select(TableMetrics.Selection(column,index)))return
      val surface=frame.put(column())
      surface.background=outline(Corners.CARD)
      surface.setPadding(px(16),px(15),px(16),px(15))
      surface.setOnLongClickListener(copy)
      val tabs=metrics.size>1 && metrics.values.map{it.title}.distinct().size==metrics.size
      val strip=if(tabs)surface.put(HorizontalScrollView(context)).apply{
        isHorizontalScrollBarEnabled=false
        isNestedScrollingEnabled=true
      }else null
      val buttons=mutableMapOf<Int,TextView>()
      val content=surface.put(ui.column())
      var selectedRow=index
      var activeColumn=column
      fun render(key:Int,series:MobilePresentation.Visual){
        activeColumn=key
        buttons.forEach{(col,tab)->
          val active=key==col
          tab.isSelected=active
          tab.background=if(active)outline(Corners.PILL) else null
          tab.setTextColor(if(active)blue else secondary)
          if(active && strip!=null)strip.post{
            if(tab.isSelected)strip.scrollTo((tab.left+tab.width/2-strip.width/2).coerceAtLeast(0),0)
          }
        }
        content.removeAllViews()
        if(!tabs)content.put(label(series.title,16,ink,true)).isAccessibilityHeadingCompat()
        VoiceDataCard(ui,content,series,OverlayReply.stateFor(series).copy(index=selectedRow),showSource={
          if(select(null)){
            frame.removeView(surface)
            scroll.visibility=View.VISIBLE
          }
        }){state->
          select(TableMetrics.Selection(key,state.index)).also{if(it)selectedRow=state.index}
        }.show()
      }
      if(strip!=null){
        val bar=row().apply{
          background=fill(soft,Corners.CARD)
          setPadding(px(3),px(3),px(3),px(3))
        }
        strip.addView(bar,FrameLayout.LayoutParams(-2,-2))
        metrics.forEach{(key,series)->
          buttons[key]=bar.put(label(series.title,14,ink,true),-2,-2).apply{
            gravity=Gravity.CENTER
            setPadding(px(14),0,px(14),0)
            minimumHeight=px(44)
            contentDescription=(if(series.type=="line")ui.t("查看走势","Show trend for ") else ui.t("对比","Compare "))+series.title
            isFocusable=true
            setKivioClickListener{
              if(key!=activeColumn && select(TableMetrics.Selection(key,selectedRow))){
                performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                render(key,series)
              }
            }
          }
        }
      }
      render(column,visual)
      scroll.visibility=View.GONE
      surface.alpha=.65f
      surface.animate().alpha(1f).setDuration(180).start()
    }
    scroll.isHorizontalScrollBarEnabled=false
    scroll.isNestedScrollingEnabled=true
    val grid=column()
    grid.background=outline(Corners.INSET)
    grid.clipToOutline=true
    grid.setPadding(1,1,1,1)
    val columns=data.layout(context.resources.configuration.fontScale,metrics.mapValues{it.value.title})
    val compact=metrics.isNotEmpty() && columns.size>=3
    scroll.isFillViewport=metrics.isNotEmpty()
    val weight=if(metrics.isNotEmpty())1f else 0f
    val pad=px(if(compact)8 else 12)
    data.rows.forEachIndexed{i,items->
      if(i>0)grid.addView(View(context).apply{setBackgroundColor(line)},LinearLayout.LayoutParams(-1,1))
      val cells=grid.put(row())
      cells.setBackgroundColor(if(i==0)soft else card)
      items.forEachIndexed{j,text->
        if(j>0)cells.addView(View(context).apply{setBackgroundColor(line)},LinearLayout.LayoutParams(1,-1))
        val metric=metrics[j]
        val cell=columns[j]
        val w=cell.width
        if(i==0 && metric!=null){
          // Keep the entire header tappable while keeping the glyph next to its label.
          val button=cells.put(row(),-2,w,weight).apply{
            gravity=Gravity.END or Gravity.CENTER_VERTICAL
            minimumHeight=px(44)
            setPadding(pad,px(8),pad,px(8))
            contentDescription=(if(metric.type=="line")ui.t("查看走势","Show trend for ") else ui.t("对比","Compare "))+metric.title
            isFocusable=true
            setKivioClickListener{performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);plot(j,metric)}
          }
          button.put(label(cell.label,15,blue,true),-2,-2).apply{
            importantForAccessibility=View.IMPORTANT_FOR_ACCESSIBILITY_NO
            if(cell.detail.isNotEmpty()){
              val header=SpannableStringBuilder(cell.label).append("\n")
              val start=header.length
              header.append(cell.detail)
              header.setSpan(RelativeSizeSpan(.8f),start,header.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
              header.setSpan(android.text.style.ForegroundColorSpan(secondary),start,header.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
              this.text=header
            }
            gravity=Gravity.END or Gravity.CENTER_VERTICAL
            setCompoundDrawablesRelative(VoiceIcon(if(metric.type=="line")"plot" else "metric",px(if(compact)13 else 15),blue),null,null,null)
            compoundDrawablePadding=px(5)
          }
        }else cells.put(label("",15,ink,i==0),-2,w,weight).apply{
          this.text=richText(reply,text,open)
          if(metric!=null)gravity=Gravity.END or Gravity.CENTER_VERTICAL
          setPadding(pad,px(8),pad,px(8))
          setFontFeatureSettings("tnum")
          movementMethod=links
          setOnLongClickListener(copy)
          if(i==0)isAccessibilityHeadingCompat()
        }
      }
    }
    scroll.addView(grid,FrameLayout.LayoutParams(-2,-2))
    if(columns.size in 2..4){
      scroll.addOnLayoutChangeListener{_,l,_,r,_,ol,_,oldRight,_->
        if(r-l==oldRight-ol)return@addOnLayoutChangeListener
        val density=context.resources.displayMetrics.density
        val room=((r-l)/density).toInt()-2
        val fitted=data.fit(columns,room,context.resources.configuration.fontScale,metrics.isNotEmpty())
        val tight=metrics.isNotEmpty() && fitted!=null && fitted[1]<columns[1].width
        val padding=px(if(tight)5 else if(compact || fitted!=null)8 else 12)
        scroll.isHorizontalScrollBarEnabled=metrics.isNotEmpty() && (fitted?.sum()?:columns.sumOf{it.width})>room
        for(i in data.rows.indices){
          val cells=grid.getChildAt(i*2) as? LinearLayout?:continue
          for(j in columns.indices){
            val view=cells.getChildAt(j*2)?:continue
            val params=view.layoutParams
            params.width=px(fitted?.get(j)?:columns[j].width)
            view.setPadding(padding,px(8),padding,px(8))
            view.layoutParams=params
          }
        }
      }
    }
    current.metrics[id]?.let{pick->metrics[pick.column]?.let{plot(pick.column,it,pick.row)}}
  }
  private fun codeBlock(code:ReplyBlocks.Code,copy:((String)->Unit)?)=with(ui){
    val box=list.put(column(),top=8)
    box.background=outline(Corners.FIELD)
    val head=box.put(row())
    head.setPadding(px(12),0,px(4),0)
    val title=head.put(label(code.language.ifEmpty{ui.t("代码","Code")},12,secondary,true).apply{
      maxLines=1;ellipsize=android.text.TextUtils.TruncateAt.END
    },-2,0,1f)
    val wrap=head.put(label(ui.t("换行","Wrap"),13,blue).apply{gravity=Gravity.CENTER},44,68)
    if(copy!=null)head.put(label(ui.t("复制","Copy"),13,blue).apply{gravity=Gravity.CENTER;setKivioClickListener{copy(code.body)}},44,68)
    val scroll=box.put(HorizontalScrollView(context).kivioBar(ui,true))
    scroll.isNestedScrollingEnabled=true
    val body=label(code.body,13,ink).apply{
      typeface=Typeface.MONOSPACE
      setPadding(px(12),px(2),px(12),px(12))
      if(copy!=null)setOnLongClickListener{copy(code.body);true}
    }
    scroll.addView(body,FrameLayout.LayoutParams(-2,-2))
    if(code.language.equals("kivio",true)){
      title.minimumHeight=px(44)
      title.gravity=Gravity.CENTER_VERTICAL
      title.compoundDrawablePadding=px(6)
      fun reveal(show:Boolean){
        scroll.visibility=if(show)VISIBLE else GONE
        wrap.visibility=scroll.visibility
        title.text=if(show)ui.t("收起原始数据","Hide raw data") else ui.t("查看原始数据","Show raw data")
        title.setCompoundDrawables(null,null,VoiceIcon(if(show)"up" else "down",px(14),faint),null)
      }
      reveal(false)
      title.setKivioClickListener{reveal(scroll.visibility!=VISIBLE)}
    }
    wrap.setKivioClickListener{
      val wrapped=body.maxWidth!=Int.MAX_VALUE && body.maxWidth>0
      body.maxWidth=if(wrapped)Int.MAX_VALUE else scroll.width.coerceAtLeast(px(90))
      wrap.text=if(wrapped)ui.t("换行","Wrap") else ui.t("不换行","Unwrap")
      wrap.isSelected=!wrapped
      scroll.scrollTo(0,0)
    }
  }
  private fun TextView.isAccessibilityHeadingCompat(){
    if(android.os.Build.VERSION.SDK_INT>=28)isAccessibilityHeading=true
  }
  private fun tools(reply:OverlayReply,open:(String)->Unit)=with(ui){
    val bucket=list.put(column(),top=2)
    val entries=reply.receipts
    val goals=reply.checklist
    val collapseAll=goals.isNotEmpty() || reply.messageOutcome!=null
    val many=entries.size>2 || goals.isNotEmpty() || reply.messageOutcome!=null && entries.isNotEmpty()
    val failed=reply.complete==false || entries.any{it.state=="failed" || it.state=="empty"}
    val active=entries.any{it.state=="running"}
    val labelText=when{
      reply.messageOutcome=="unverified"->ui.t("发送结果待核实","Send unconfirmed")
      reply.messageOutcome=="failed"->ui.t("应用提示发送失败","App reported a send failure")
      active->ui.t("正在处理","Working")
      failed->ui.t("有步骤未完成","Incomplete")
      reply.complete==true->ui.t("任务完成","Completed")
      else->ui.t("操作记录","Activity")
    }
    val status=if(failed)warning else if(reply.complete==true)success else faint
    fun store(next:OverlayReply.DisplayState):Boolean {
      if(reply.owner!=null && !save(reply.owner,next))return false
      current=next
      bucket.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
      return true
    }
    val head=bucket.put(row())
    val heading=when{
      reply.messageOutcome!=null->labelText
      goals.size==1 && entries.isNotEmpty()->labelText+" · "+entries.size+ui.t(" 项操作",if(entries.size==1)" action" else " actions")
      goals.isNotEmpty()->ui.t("任务目标","Goals")+" · "+reply.checkedCount+"/"+goals.size
      many->labelText+" · "+entries.size+ui.t(" 项","")
      else->labelText
    }
    val summary=label(heading,13,secondary,true)
    val symbol=VoiceIcon(if(failed)"alert" else "list",px(16),status)
    fun caret(){
      summary.setCompoundDrawables(symbol,null,
          if(many)VoiceIcon(if(current.expanded)"up" else "down",px(14),faint) else null,null)
    }
    if(many || failed || reply.complete==true && reply.skill.isBlank()){
      head.put(summary,-2,-2)
      summary.minimumHeight=px(if(many)40 else 32)
      summary.compoundDrawablePadding=px(6)
      caret()
    }
    if(reply.skill.isNotBlank()){
      val tag=head.put(label(reply.skill,13,faint),-2,0,1f,start=if(head.childCount==0)5 else 8)
      tag.setCompoundDrawables(VoiceIcon("star",px(13),blue),null,null,null)
      tag.compoundDrawablePadding=px(5)
      tag.minimumHeight=px(30)
    }
    reply.ticket?.takeIf{!active && !failed}?.let{ticket->
      skillCard=VoiceSkillCard(ui,ticket,head,bucket,{smoothScrollTo(0,head.bottom)},reviewSkill,writeSkill)
    }
    val tools=bucket.put(column())
    fun bindGoals(){
      if(goals.isEmpty() || !current.expanded)return
      val group=tools.getChildAt(0) as LinearLayout
      if(group.childCount>0)return
      for(g in goals){
        val line=group.put(row(),top=5)
        line.gravity=Gravity.TOP
        val dot=line.put(icon(if(g.done)VoiceIcon("check",px(11),Color.WHITE) else null),15,15,top=3)
        dot.background=if(g.done)fill(success,Corners.PILL) else fill(Color.TRANSPARENT,Corners.PILL,strong)
        dot.scaleType=ImageView.ScaleType.CENTER
        val title=when{
          g.goal.isBlank()->ui.t("打开 ","Open ")+g.app
          g.app in g.goal->g.goal
          else->g.app+" · "+g.goal
        }
        line.put(label(title,14,if(g.done)secondary else ink),-2,0,1f,start=9)
        line.contentDescription=ui.t(if(g.done)"已核对" else "待办",if(g.done)"Verified" else "Pending")+" · "+title
      }
    }
    if(goals.isNotEmpty()){
      tools.put(column()).visibility=if(current.expanded)VISIBLE else GONE
      bindGoals()
    }
    if(many){
      summary.isFocusable=true
      summary.setKivioClickListener{
        if(store(current.copy(expanded=!current.expanded))){
          caret()
          bindGoals()
          val limit=if(collapseAll)tools.childCount else tools.childCount-1
          for(i in 0 until limit)tools.getChildAt(i).visibility=if(current.expanded)VISIBLE else GONE
          if(android.animation.ValueAnimator.areAnimatorsEnabled()){
            tools.alpha=.6f;tools.animate().alpha(1f).setDuration(140).start()
          }
        }
      }
    }
    entries.forEachIndexed{i,item->
      val tile=tools.put(column(),top=6)
      tile.background=outline(Corners.CARD)
      tile.visibility=if(many && !current.expanded && (collapseAll || i!=entries.lastIndex))GONE else VISIBLE
      val r=tile.put(row())
      r.minimumHeight=px(51)
      r.setPadding(px(12),px(9),px(12),px(9))
      val glyph=r.put(icon(VoiceIcon(item.kind,px(17),secondary)),31,31)
      glyph.scaleType=ImageView.ScaleType.CENTER
      glyph.background=fill(soft,Corners.INSET)
      val title=r.put(column(),-2,0,1f,start=9)
      title.put(label(item.title,14,ink,true))
      val sub=if(item.target.isNotBlank())title.put(label(item.target,12,faint),top=2) else null
      if(item.count>0)r.put(label(if(item.kind=="search")ui.t("${item.count} 条","${item.count} ${if(item.count==1)"result" else "results"}") else ui.t("${item.count} 次","×${item.count}"),12,faint),-2,-2,start=6)
      val error=item.state=="failed" || item.state=="empty"
      val done=item.state=="done"
      if(done){
        val tick=r.put(icon(VoiceIcon("check",px(13),success)),20,20,start=7)
        tick.background=fill(success and 0xffffff or 0x1c000000,Corners.PILL)
        tick.scaleType=ImageView.ScaleType.CENTER
        tick.contentDescription=item.status
      }else r.put(label(item.status,12,if(error)warning else blue),-2,-2,start=6)
      val more=r.put(icon(null),14,14,start=6)
      val detail=tile.put(column())
      detail.setPadding(px(14),0,px(14),px(12))
      val info=when{
        error && item.kind=="open_chat"->ui.t("未能同时核对所选好友、单聊标题和输入框，未填写消息。","Could not verify the chosen contact, chat title and message field together. Nothing was typed.")
        error && item.kind in setOf("chat_image","contact_image")->ui.t("未能从当前画面读出可核对的姓名。","Could not verify a name in the current image.")
        error->ui.t("本次未取得可用结果。","No result returned.")
        item.state=="running"->ui.t("正在处理…","Working…")
        item.state=="sent" && item.kind=="open"->ui.t("已请求系统打开，尚未核实页面。","Open requested. Page not verified.")
        else->item.detail.ifBlank{item.status}
      }
      detail.put(label(info,13,faint))
      if(item.kind=="search")for(source in item.sources){
        val domain=reply.sources[source.url]?:continue
        val link=detail.put(column(),top=6)
        link.put(label(source.label.ifBlank{domain}+" ↗",14,blue)).maxLines=2
        link.put(label(domain,12,faint)).maxLines=1
        link.minimumHeight=px(46)
        link.setKivioClickListener{open(source.url)}
      }
      fun reflect(){
        val expanded=i in current.details
        detail.visibility=if(expanded)VISIBLE else GONE
        more.setImageDrawable(VoiceIcon(if(expanded)"up" else "down",px(14),faint))
        // The goal already names the app. Keep the target on demand and for multi-app tasks.
        sub?.visibility=if(!expanded && goals.singleOrNull()?.app==item.target)GONE else VISIBLE
        sub?.maxLines=if(expanded)8 else 1
        sub?.ellipsize=android.text.TextUtils.TruncateAt.END
      }
      reflect()
      r.isFocusable=true
      r.setKivioClickListener{
        val next=if(i in current.details)current.details-i else current.details+i
        if(store(current.copy(details=next))){
          reflect()
          detail.alpha=.4f;detail.animate().alpha(1f).setDuration(140).start()
        }
      }
    }
    bucket.setPadding(px(4),0,px(4),px(5))
  }
}
