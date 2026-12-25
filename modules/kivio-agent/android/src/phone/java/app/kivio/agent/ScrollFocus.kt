package app.kivio.agent

/** A single visual request. The model can choose a current region, never
 * supply a rectangle or make an OCR token into a touch target. */
internal class ScrollFocus {
  private data class Region(val app:String,val window:Int,val viewport:List<Int>,val role:String,val key:String,val bounds:String)
  private var next:Region?=null
  private fun match(page:ObservedPage,n:Control)=Region(page.app,page.window,page.viewport,n.role,n.key,n.bounds)
  @Synchronized fun reset(){next=null}
  @Synchronized fun choose(page:ObservedPage,nodes:List<Control>,id:Int):Boolean{
    next=null
    val n=nodes.singleOrNull{it.id==id}?:return false
    if(!n.horizontalScroll || !n.navigationSafe(page.app) || !VisibleNavigation.horizontalRead(page) ||
      ScreenPrivacy.shouldHideImage(page) || n !in page.nodes)return false
    next=match(page,n)
    return true
  }
  data class Crop(val x:Int,val y:Int,val width:Int,val height:Int,val bounds:String)
  @Synchronized fun take(page:ObservedPage,nodes:List<Control>,reading:ScreenReading?,width:Int,height:Int):Crop?{
    val request=next?:return null
    next=null
    if(reading==null || !reading.complete || reading.privateImage || width<=0 || height<=0 ||
       !VisibleNavigation.horizontalRead(page) || ScreenPrivacy.shouldHideImage(page))return null
    if(nodes.none{it.horizontalScroll && it.navigationSafe(page.app) && it in page.nodes && match(page,it)==request})return null
    val v=page.viewport
    val b=request.bounds.split(' ').map{it.toIntOrNull()?:return null}
    if(v.size!=4 || b.size!=4 || b[0]<v[0] || b[1]<v[1] || b[2]>v[2] || b[3]>v[3] ||
       b[2]<=b[0] || b[3]<=b[1])return null
    // A foreground capture covers only its own window. A virtual display
    // capture may also contain margins outside that window.
    val window=v[2]-v[0]==reading.width && v[3]-v[1]==reading.height
    if(!window && (v[0]<0 || v[1]<0 || v[2]>reading.width || v[3]>reading.height))return null
    fun px(i:Int,span:Int,full:Int):Int{
      val start=if(window)v[i%2] else 0
      return ((b[i].toLong()-start)*span/full).toInt()
    }
    val left=px(0,width,reading.width)
    val top=px(1,height,reading.height)
    val right=px(2,width,reading.width)
    val bottom=px(3,height,reading.height)
    if(left<0 || top<0 || right>width || bottom>height || right-left<32 || bottom-top<32)return null
    return Crop(left,top,right-left,bottom-top,request.bounds)
  }
}
