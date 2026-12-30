package app.kivio.agent

/** Direction evidence for a container that advertises only forward/back.
 * Collect direct child rectangles in the existing accessibility walk.
 * No labels, descendants, actions or node handles enter this calculation. */
internal class ScrollGeometry(private val left:Int,private val top:Int,private val right:Int,private val bottom:Int){
  data class Axes(val vertical:Boolean,val horizontal:Boolean,val rtl:Boolean)
  private data class Cell(val left:Int,val top:Int,val right:Int,val bottom:Int,val row:Int?,val column:Int?)
  private val cells=ArrayList<Cell>()

  fun add(x0:Int,y0:Int,x1:Int,y1:Int,row:Int?=null,column:Int?=null){
    val l=maxOf(left,x0)
    val t=maxOf(top,y0)
    val r=minOf(right,x1)
    val b=minOf(bottom,y1)
    if(l<r && t<b)cells.add(Cell(l,t,r,b,row?.takeIf{it>=0},column?.takeIf{it>=0}))
  }

  /** isScrollable alone gives no axis. A stack of children sharing a
   * column is evidence even for a custom container without collectionInfo. */
  fun vertical(axes:Axes,role:String):Boolean {
    if(axes.horizontal || role=="HorizontalScrollView" || role=="ViewPager")return false
    if(axes.vertical || role=="ScrollView" || role=="NestedScrollView")return true
    if(cells.size<2)return false
    val stack=cells.sortedBy{it.top}
    return stack.zipWithNext().all{(a,b)->
      a.bottom<=b.top && minOf(a.right,b.right)>maxOf(a.left,b.left)
    }
  }

  /** A multi-row grid is not a carousel just because the viewport shows
   * one row. A single visible page requires native collection evidence.
   * Reject conflicting column order rather than reverse the requested move. */
  fun resolve(rows:Int?,columns:Int?,rtl:Boolean,legacyList:Boolean=false):Axes?{
    val declared=collection(rows,columns,rtl)
    if((rows?:0)>1 || cells.size<2)return declared
    val sorted=cells.sortedBy{it.left}
    if(sorted.mapNotNull{it.row}.distinct().size>1 || rows==1 && sorted.any{(it.row?:0)>0})
      return if(declared.horizontal)null else declared
    val overlap=sorted.minOf{it.bottom}.toLong()-sorted.maxOf{it.top}
    val aligned=overlap*2>=sorted.minOf{it.bottom.toLong()-it.top} &&
      sorted.zipWithNext().all{(a,b)->a.right<=b.left}
    if(!aligned){
      // Accessibility can flatten one item into several labels. Without
      // native row evidence, two bands might instead be a vertical grid.
      if(!declared.horizontal && sorted.none{it.row==0 && it.column!=null}){
        // Older RecyclerView versions may report -1 x -1 and expose
        // only the labels, in adapter order, plus FORWARD/BACKWARD.
        if(!legacyList || (rows?:0)>0 || (columns?:0)>0 || sorted.any{it.row!=null || it.column!=null})return declared
        val groups=flattened(sorted)?:return declared
        return if(columnTraversal(groups))Axes(false,true,rtl) else declared
      }
      val groups=flattened(sorted)?:return null
      if(!declared.horizontal && (groups.any{group->group.none{it.row==0 && it.column!=null}} ||
          (sorted.maxOf{it.right}.toLong()-sorted.first().left)*2<right.toLong()-left))return null
      return direction(groups.map{group->group.firstNotNullOfOrNull{it.column}},columns,rtl)
    }
    if(columns==1)return null
    // A short toolbar in the corner of a generic container is insufficient.
    if(!declared.horizontal && (sorted.last().right.toLong()-sorted.first().left)*2<right.toLong()-left)
      return declared
    return direction(sorted.map{it.column},columns,rtl)
  }

  // Keep the physical order, including unnumbered columns. Never let
  // two different cells claim the same item or a nonexistent position.
  private fun direction(columns:List<Int?>,count:Int?,rtl:Boolean):Axes?{
    val indices=columns.mapIndexedNotNull{i,index->index?.let{i to it}}
    if(count!=null && count>0 && (columns.size>count || indices.any{it.second>=count}))return null
    val reversed=when{
      indices.size<2->rtl
      indices.zipWithNext().all{(a,b)->b.second-a.second>=b.first-a.first}->false
      indices.zipWithNext().all{(a,b)->a.second-b.second>=b.first-a.first}->true
      else->return null
    }
    return Axes(vertical=false,horizontal=true,rtl=reversed)
  }

  // Avoid turning a row-major grid or an incidental toolbar into a
  // carousel. Each adapter item must be traversed as an uninterrupted
  // stack of labels, with multiple stacks spanning the visible list.
  private fun columnTraversal(groups:List<List<Cell>>):Boolean {
    val full=groups.filter{it.size>=2 || wholeItem(it)}
    if(full.size<3 || (groups.last().maxOf{it.right}.toLong()-groups.first().minOf{it.left})*4 <
        (right.toLong()-left)*3)return false
    if(full.any{g->(g.maxOf{it.bottom}.toLong()-g.minOf{it.top})*3 < (bottom.toLong()-top)*2})return false
    val ordered=groups.map{group->group.sortedBy{it.top}}
    return cells==ordered.flatten() || cells==ordered.asReversed().flatten()
  }

  // Recycled items can retain a full-height wrapper while the previous
  // visible item's labels are still direct children in that same tree.
  private fun wholeItem(group:List<Cell>)=group.singleOrNull()?.let{it.top==top && it.bottom==bottom}==true

  private fun flattened(sorted:List<Cell>):List<List<Cell>>?{
    val groups=mutableListOf<MutableList<Cell>>()
    var end=left
    for(cell in sorted){
      if(cell.left>=end)groups.add(mutableListOf())
      val group=groups.last()
      // No overlapping boxes, transitive chains across neighbours or
      // conflicting item identities within the same projected column.
      for(other in group){
        val common=minOf(cell.right,other.right).toLong()-cell.left
        if(common*2<minOf(cell.right.toLong()-cell.left,other.right.toLong()-other.left) ||
           cell.top<other.bottom && other.top<cell.bottom ||
           cell.column!=null && other.column!=null && cell.column!=other.column)return null
      }
      group.add(cell)
      end=maxOf(end,cell.right)
    }
    // A cut-off edge may expose just one label but does not count as
    // an aligned column. Require two separate bands shared by the rest.
    val full=groups.filter{it.size>=2}
    if(full.isEmpty() || full.size+groups.count(::wholeItem)<2 ||
        groups.any{g->g.size==1 && !wholeItem(g) && g.first().left!=left && g.first().right!=right})return null
    val reference=full.minBy{it.size}
    val bands=reference.count{a->
      full.all{group->group.any{b->
        val overlap=minOf(a.bottom,b.bottom).toLong()-maxOf(a.top,b.top)
        // A tall label straddling two rows must not count for both.
        overlap*2>maxOf(a.bottom.toLong()-a.top,b.bottom.toLong()-b.top)
      }}
    }
    return groups.takeIf{bands>=2}
  }

  companion object {
    fun collection(rows:Int?,columns:Int?,rtl:Boolean)=Axes(
      vertical=(rows?:0)>1 && (columns?:0)<=1,
      horizontal=rows==1 && (columns?:0)>1,
      rtl=rtl)
  }
}
