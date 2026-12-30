package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ScrollRegionTest {
  private val app=TargetApp("read.only","Catalog")
  private val outer=Control(1,"","ScrollView","page",false,"0 0 500 800","down")
  private val strip=Control(2,"","RecyclerView","series",false,"0 140 500 260","right",inCollection=true)
  private val back=strip.copy(id=3,kind="left")
  private val next=Decision("scroll",2)
  @Test fun visibleRangesUseOnlyTheLabelsInEachVerticalViewport(){
    val second=outer.copy(id=4,bounds="510 0 1050 800")
    val labels=listOf(ScreenLine("C",511,200,575,240),ScreenLine("B",40,220,120,250),
      ScreenLine("A",20,24,55,40),ScreenLine("offscreen",12,400,31,416),ScreenLine("D",622,700,765,757))
    val controls=listOf(outer,second)
    val page=ObservedPage(app.packageId,8,controls,listOf("A","B","C","D"),positions=labels)
    val areas=ScrollRegion.describe(page,controls)
    assertEquals("""["A","B"]""",areas.getJSONObject(0).getJSONArray("visibleRange").toString())
    assertEquals("""["C","D"]""",areas.getJSONObject(1).getJSONArray("visibleRange").toString())
    for(redacted in listOf(page.copy(blocked=true),page.copy(positions=emptyList()),
        page.copy(text=page.text+"1234567890123456"))){
      val hints=ScrollRegion.describe(redacted,controls)
      assertFalse(hints.toString().contains("visibleRange"))
    }
  }

  @Test fun focusIsLocalToOneOfferedStripAndMapsTheCurrentFrameOnly(){
    val page=canvas(0)
    val focus=ScrollFocus()
    val reading=ScreenReading(500,800,emptyList())
    assertFalse(focus.choose(page,page.nodes,1))
    assertFalse(focus.choose(page,page.nodes.drop(2),2))
    assertTrue(focus.choose(page,page.nodes,2))
    assertEquals(ScrollFocus.Crop(0,70,250,60,strip.bounds),focus.take(page,page.nodes,reading,250,400))
    assertNull(focus.take(page,page.nodes,reading,250,400))
    for(changed in listOf(page.copy(window=90),page.copy(app="other.app"),page.copy(hasEditor=true),
        page.copy(blocked=true),page.copy(nodes=listOf(outer)),page.copy(viewport=listOf(0,0,400,750)))){
      assertTrue(focus.choose(page,page.nodes,2))
      assertNull(focus.take(changed,changed.nodes,reading,250,400))
    }
    assertTrue(focus.choose(page,page.nodes,2))
    assertNull(focus.take(page,page.nodes,reading.copy(complete=false),250,400))
  }
  @Test fun smallScrollIsOfferedAndAcceptedOnlyOnDeclaringControls(){
    for(main in listOf(true,false))for(small in listOf(true,false)){
      val page=sample().copy(nodes=listOf(outer,strip.copy(granular=small)))
      val planner=AgentPlanner{body->
        val content=JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
        assertEquals(small,content.getJSONArray("controls").getJSONObject(1).optBoolean("smallScroll"))
        val message=JSONObject().put("content","""{"type":"scroll","id":2,"amount":"small"}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      val result=runCatching{planner.decide(JSONObject().put("model","test"),"Read the series",listOf(app),
        app,page,emptyList(),false,null,foreground=main)}
      if(small)assertEquals(next.copy(amount=ScrollAmount.SMALL),result.getOrThrow())
      else assertTrue(result.exceptionOrNull() is PageProgress.Rejected)
    }
  }
  private fun sample(start:Int=0,news:String="Banner A",labelOnly:Boolean=false):ObservedPage{
    val cells=(0..4).flatMap{n->
      val x=n*100
      val time=ScreenLine((start+n).toString().padStart(2,'0')+":00",x+9,154,x+91,190)
      if(labelOnly)listOf(time) else listOf(time,ScreenLine((n+start+11).toString()+"°",x+20,202,x+80,245))
    }
    val all=cells+ScreenLine(news,20,20,200,60)+ScreenLine("Hours",20,78,160,128)
    return ObservedPage(app.packageId,4,listOf(outer,strip,back),all.map{it.text},
      positions=all,viewport=listOf(0,0,500,800))
  }
  @Test fun onlyTwoMatchingOfferedLabelsOfTheSameNodeCanSupplyTheUnit(){
    val page=sample()
    val original=page.positions.single{it.text=="11°"}
    fun read(value:String,description:String,paired:Boolean=true,offered:Boolean=true,shift:Int=0):List<List<String>>{
      val visible=original.copy(text=value,paired=paired)
      val spoken=visible.copy(text=description,left=visible.left+shift,right=visible.right+shift)
      val labels=page.positions-original+visible+spoken
      val observed=page.copy(positions=labels,text=labels.filter{offered || it!=spoken}.map{it.text})
      return ScrollRegion.columns(observed,strip,completeOnly=true)
    }
    val spoken="11 degrees Fahrenheit"
    assertEquals(listOf("00:00","11°F"),read("11°",spoken).first())
    for(result in listOf(read("11°",spoken,paired=false),read("11°",spoken,offered=false),
      read("11°",spoken,shift=1),read("11°","12 degrees Celsius"),read("11°C",spoken))){
      assertFalse(result.flatten().contains("11°F"))
      assertFalse(result.flatten().contains("11°C"))
      assertFalse(result.flatten().contains("11°"))
    }
    assertFalse(ScrollRegion.detectMove(page,page,strip))
  }

  @Test fun onlyAnExplicitAlignedTickCanTouchTheEdgeOfAVerifiedColumn(){
    val page=sample()
    val mark=ScreenLine("10 PM",0,154,104,190)
    val number=ScreenLine("40°F",20,202,80,245)
    fun columns(tick:ScreenLine=mark,value:ScreenLine=number):List<List<String>>{
      val rest=page.positions.filter{it.left>100}
      val lines=rest+tick+value
      return ScrollRegion.columns(page.copy(text=lines.map{it.text},positions=lines),strip,completeOnly=true)
    }
    assertEquals(listOf("10 PM","40°F"),columns().first())
    for(data in listOf(columns(mark.copy(text="Now")),columns(mark.copy(left=-1)),columns(mark.copy(right=70)),
      columns(value=number.copy(left=0)),columns(mark.copy(text="10…")),columns(mark.copy(right=130)))){
      assertFalse(data.flatten().contains("40°F"))
    }
  }

  private fun canvas(x:Int,dy:Int=0,width:Int=1450):ObservedPage{
    val bar=strip.copy(role="HorizontalScrollView")
    val child=ScrollRegion.Content(x,140+dy,x+width,255+dy)
    val raw=ScrollRegion.Strip(bar.key,bar.bounds,140,260,child)
    val labels=listOf(ScreenLine("Hourly",8,93,95,130),ScreenLine("Daily",8,275,95,315),
      ScreenLine("not offered",12,130,100,139))
    return sample().copy(nodes=listOf(outer,bar,bar.copy(id=3,kind="left")),text=listOf("Hourly","Daily"),
      positions=labels,nativeStrips=listOf(raw))
  }

  @Test fun anUnlabelledCanvasMustMoveAlongTheSelectedAxisAndKeepItsShape(){
    val before=canvas(0)
    val moved=canvas(-450)
    assertTrue(moved.changedSince(before,next))
    assertTrue(before.changedSince(moved,Decision("scroll",3)))
    assertNotEquals(VisibleNavigation.readScroll(before,next),VisibleNavigation.readScroll(moved,next))
    for(page in listOf(before,canvas(-450,20),canvas(-450,width=1500),canvas(-1),
        moved.copy(window=2),moved.copy(hasEditor=true),moved.copy(blocked=true))){
      assertFalse(page.changedSince(before,next))
    }
    assertFalse(before.changedSince(moved,next))
  }

  @Test fun aClippedCanvasOnlyAcceptsTheReceiptForItsOwnObservationAndDirection(){
    val before=canvas(0,width=500)
    val bar=before.nativeStrips.single()
    val motion=ScrollRegion.Motion(bar.token,"right",160)
    val moved=before.copy(nativeStrips=listOf(bar.copy(motion=motion)))
    assertTrue(moved.changedSince(before,next))
    assertFalse(moved.changedSince(canvas(0,width=500),next))
    assertFalse(moved.changedSince(before,Decision("scroll",3)))
    assertFalse(moved.changedSince(moved,next))
  }

  // AOSP clips the child to the same rectangle before and after a native
  // page turn. Only getDrawingRect() on the parent supplies the offset.
  private fun clipped(x:Int,y:Int=0,width:Int=500,height:Int=120,
                      left:Boolean=x>0,right:Boolean=true):ObservedPage{
    val base=canvas(0,width=500)
    val drawing=ScrollRegion.Drawing(x,y,width,height,left,right)
    val active=base.nodes.filter{it.kind!="right" || right}.filter{it.kind!="left" || left}
    return base.copy(nodes=active,nativeStrips=listOf(base.nativeStrips.single().copy(drawing=drawing)))
  }

  @Test fun drawingOffsetWorksWithNoEventAndNoChangeInChildBounds(){
    val first=clipped(0)
    val middle=clipped(480)
    val later=clipped(960)
    val end=clipped(1130,right=false)
    val prev=Decision("scroll",3)
    assertTrue(middle.changedSince(first,next))
    assertEquals(middle.nodes,later.nodes)
    assertEquals(middle.nativeStrips.single().child,later.nativeStrips.single().child)
    assertTrue(later.changedSince(middle,next))
    assertTrue(end.changedSince(later,next))
    assertTrue(later.changedSince(end,prev))
    assertTrue(first.changedSince(middle,prev))
    assertNotEquals(VisibleNavigation.readScroll(middle,next),VisibleNavigation.readScroll(later,next))
  }

  @Test fun changingActionsLayoutOrDirectionAloneDoesNotProveHorizontalMovement(){
    val start=clipped(300)
    for(result in listOf(start,clipped(299),clipped(304),clipped(0),clipped(810,y=20),
        clipped(810,height=121),clipped(810,width=470),clipped(810,left=false),
        clipped(810).copy(selectedTabs=setOf("elsewhere")),clipped(810).copy(hasDraft=true))){
      assertFalse(result.changedSince(start,next))
    }
    assertFalse(clipped(0,left=true).changedSince(clipped(0),next))
    assertFalse(clipped(400).changedSince(start,Decision("scroll",3)))
    val partial=clipped(0,height=240)
    assertEquals(50,ScrollRegion.describe(partial,partial.nodes).getJSONObject(0).getInt("visiblePercent"))
  }

  @Test fun areaHintsAreLimitedToOfferedTextAndReportPartialHeight(){
    val full=canvas(0)
    val page=full.copy(nativeStrips=listOf(full.nativeStrips.single().copy(bottom=380)))
    val area=ScrollRegion.describe(page,page.nodes).getJSONObject(0)
    assertEquals("Hourly",area.getJSONArray("above").getString(0))
    assertEquals("Daily",area.getJSONArray("below").getString(0))
    assertFalse(area.toString().contains("not offered"))
    assertTrue(area.getBoolean("noNativeText"))
    assertTrue(area.getBoolean("clippedBottom"))
    assertEquals(50,area.getInt("visiblePercent"))
    assertFalse(area.has("columns"))
  }

  @Test fun firstReadOfASingleUnlabelledChildOffersOnlyItsNativeDirection(){
    val frame=canvas(0)
    val page=frame.copy(nodes=frame.nodes.take(2))
    val bar=page.nodes.last()
    val actions=setOf(VisibleScroll.FORWARD)
    assertEquals(VisibleScroll.FORWARD,VisibleScroll.choose("right",bar.role,bar.key,actions))
    assertNull(VisibleScroll.choose("left",bar.role,bar.key,actions))
    assertNull(VisibleScroll.choose("down",bar.role,bar.key,actions))
    assertNull(VisibleScroll.choose("right",bar.role,bar.key,emptySet()))
    assertTrue(VisibleNavigation.allowed(page,next,"Read the chart"))
    assertFalse(NativeRead.structured(page))
    val first=ScrollRegion.describe(page,page.nodes)
    assertEquals("[2]",first.getJSONObject(0).getJSONArray("ids").toString())
    assertEquals("y",first.getJSONObject(1).getString("axis"))
    val news=page.copy(text=page.text+"A new headline")
    assertEquals(VisibleNavigation.readScroll(page,next),VisibleNavigation.readScroll(news,next))
    assertFalse(news.changedSince(page,next))
  }

  @Test fun sameFrameSamplesPreserveBothEdgesAndOnlyCurrentActionsOnBothDisplays(){
    val page=clipped(0)
    val floating=ScreenLine("18:30 · 7u",8,141,125,163)
    val ticks=(0..9).map{i->ScreenLine("${i+10}:00",i*50,218,i*50+44,246)}
    val reading=ScreenReading(500,800,ticks.reversed()+floating+ScreenLine("OTHER 2",0,262,98,285))
    for(main in listOf(true,false)){
      val planner=AgentPlanner{body->
        val messages=body.getJSONArray("messages")
        val state=JSONObject(messages.getJSONObject(1).getString("content"))
        val regions=state.getJSONArray("scrollAreas")
        val item=regions.getJSONObject(0)
        val directions=item.getJSONObject("directions")
        assertEquals(2,directions.getInt("right"))
        assertFalse(directions.has("left"))
        assertEquals(1,regions.getJSONObject(1).getJSONObject("directions").getInt("down"))
        val rows=item.getJSONArray("ocrSample")
        assertTrue(rows.length() in 3..6)
        assertEquals(floating.text,rows.getJSONArray(0).getString(0))
        assertEquals(66,rows.getJSONArray(0).getInt(1))
        assertEquals(152,rows.getJSONArray(0).getInt(2))
        assertTrue(rows.toString().contains("10:00") && rows.toString().contains("19:00"))
        assertFalse(regions.toString().contains("OTHER"))
        assertFalse(regions.getJSONObject(1).has("ocrSample"))
        assertEquals(reading.lines.size,state.getJSONArray("ocr").length())
        assertTrue(regions.toString().length<=850)
        val message=JSONObject().put("content","""{"type":"scroll","id":2}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      assertEquals(next,planner.decide(JSONObject().put("model","test"),"Read the series",listOf(app),
        app,page,emptyList(),false,null,foreground=main,reading=reading))
    }
  }

  @Test fun samplesStayInTheirOwnRegionAndOutsideTheEvidenceHistory(){
    val first=clipped(340)
    val second=first.nodes[1].copy(id=5,key="another",bounds="0 230 500 500")
    val page=first.copy(nodes=first.nodes+second,positions=emptyList())
    val frame=ScreenReading(500,800,listOf(ScreenLine("A 1",12,180,100,200),
      ScreenLine("B 2",55,280,110,300),ScreenLine("overlap 3",10,235,80,252),
      ScreenLine("clipped 4",14,110,110,170)))
    val regions=ScrollRegion.describe(page,page.nodes,frame)
    assertEquals("""[["A 1",56,190]]""",regions.getJSONObject(0).getJSONArray("ocrSample").toString())
    assertEquals("""[["B 2",82,290]]""",regions.getJSONObject(1).getJSONArray("ocrSample").toString())
    assertTrue((0 until regions.length()).none{regions.getJSONObject(it).has("columns")})
    assertFalse(ScrollRegion.describe(page,page.nodes).toString().contains("ocrSample"))
    assertFalse(page.changedSince(page,next))
    val dense=frame.copy(lines=List(120){n->ScreenLine("axis-${n}-abcdefg",n,151+n,n+33,185+n)})
    assertTrue(ScrollRegion.describe(page,page.nodes,dense).toString().length<=850)
  }

  @Test fun samplesAreAbsentForPrivateOrUnusableReadingsAndNativeColumns(){
    val page=clipped(0)
    val reading=ScreenReading(500,800,listOf(ScreenLine("Peak 37",8,143,125,169)))
    for(other in listOf(page.copy(blocked=true),page.copy(hasEditor=true),page.copy(hasDraft=true),
        page.copy(text=listOf("验证码")),sample())){
      assertFalse(ScrollRegion.describe(other,other.nodes,reading).toString().contains("ocrSample"))
    }
    for(other in listOf(reading.copy(width=199),reading.copy(complete=false),
        reading.copy(lines=reading.lines+ScreenLine("验证码",10,355,88,389)))){
      assertFalse(ScrollRegion.describe(page,page.nodes,other).toString().contains("ocrSample"))
    }
  }

  @Test fun nativeDirectionsTakePriorityAndLogicalActionsRespectAxisAndReadingOrder(){
    val forward=setOf(VisibleScroll.FORWARD,VisibleScroll.BACKWARD)
    fun choose(dir:String,role:String,rtl:Boolean=false,h:Boolean=false,v:Boolean=false,
               actions:Set<VisibleScroll> = forward)=VisibleScroll.choose(dir,role,"items",actions,
        verticalCollection=v,horizontalCollection=h,rtl=rtl)
    assertEquals(VisibleScroll.RIGHT,choose("right","View",rtl=true,actions=forward+VisibleScroll.RIGHT+VisibleScroll.PAGE_RIGHT))
    assertEquals(VisibleScroll.PAGE_LEFT,choose("left","View",actions=forward+VisibleScroll.PAGE_LEFT))
    assertNull(choose("left","ViewPager",actions=forward+VisibleScroll.RIGHT))
    assertNull(choose("down","RecyclerView",h=true))
    assertNull(choose("right","ScrollView",h=true))
    assertNull(choose("right","ViewPager2"))
    assertNull(choose("right","RecyclerView",v=true,h=true))
    assertNull(choose("next","ViewPager"))
    assertEquals(VisibleScroll.BACKWARD,choose("right","ViewPager2",true,true))
    assertEquals(VisibleScroll.FORWARD,choose("left","RecyclerView",true,true))
    for(role in listOf("ViewPager","HorizontalScrollView")){
      assertEquals(VisibleScroll.FORWARD,choose("right",role))
      assertEquals(VisibleScroll.BACKWARD,choose("left",role))
    }
    for(role in listOf("NumberPicker","SeekBar","Slider","EditText","Spinner","Switch","RatingBar"))
      assertNull(choose("right",role,h=true,actions=forward+VisibleScroll.RIGHT))
  }

  @Test fun overlayRotationStallsOnlyTheChosenDirectionOnThisStrip(){
    val first=sample()
    val update=sample(news="Banner B")
    val trail=PageProgress()
    assertFalse(update.changedSince(first,next))
    assertEquals(VisibleNavigation.readScroll(first,next),VisibleNavigation.readScroll(update,next))
    assertTrue(trail.unchanged(first,next,update))
    assertEquals(listOf(outer,back),trail.liveOptions(update))
    assertEquals(listOf(outer,back),trail.liveOptions(sample(news="Banner C")))
    assertEquals(first.nodes,trail.liveOptions(sample(2)))
    assertFalse(trail.unchanged(first,next,update.copy(window=77)))
    assertTrue(update.stableNavigation(first,next))
    assertFalse(update.copy(nodes=listOf(outer,strip.copy(bounds="0 160 500 300"))).stableNavigation(first,next))
  }

  @Test fun aSharedColumnOutweighsIdenticalNumbersFromUnrelatedItems(){
    fun page(vararg data:String):ObservedPage {
      val cells=data.flatMapIndexed{i,column->
        column.split("/").mapIndexed{j,label->
          ScreenLine(label,i*100+10,145+j*36,i*100+90,175+j*36)
        }
      }
      return sample().copy(positions=cells,text=cells.map{it.text})
    }
    // C moved left. The same percentages show up farther to the right
    // on this page, but now describe D and E rather than A and B.
    val a="41°/5%/A"
    val b="40°/10%/B"
    val c="39°/20%/C"
    val d="38°/5%/D"
    val e="37°/10%/E"
    val f="36°/20%/F"
    val first=page(a,b,c)
    val later=page(c,d,e,f)
    assertTrue(later.changedSince(first,next))
    assertTrue(first.changedSince(later,Decision("scroll",back.id)))
    assertFalse(first.changedSince(later,next))
    assertFalse(later.changedSince(first,Decision("scroll",back.id)))
    assertFalse(first.changedSince(first,next))
    assertFalse(page(a,d,c).changedSince(first,next))
    assertFalse(page(b,a,c).changedSince(first,next))
    assertFalse(page(c,d,e,f).copy(window=7).changedSince(first,next))
    val down=Decision("scroll",outer.id)
    assertFalse(later.changedSince(first,down))
    val one=ScreenLine("Body",10,410,110,480)
    val two=ScreenLine("Summary",10,510,110,580)
    val text=listOf(one,two)
    val moved=text.map{it.copy(top=it.top-90,bottom=it.bottom-90)}
    assertTrue(later.copy(positions=later.positions+moved).changedSince(first.copy(positions=first.positions+text),down))
  }

  @Test fun counterLikeLabelsAreRealProgressWhenASequenceMoves(){
    val first=sample(4,labelOnly=true)
    val second=sample(6,labelOnly=true)
    assertTrue(second.changedSince(first,next))
    assertFalse(first.changedSince(second,next))
    assertTrue(first.changedSince(second,Decision("scroll",back.id)))
    assertNotEquals(VisibleNavigation.readScroll(first,next),VisibleNavigation.readScroll(second,next))
    assertTrue(sample(12,labelOnly=true).changedSince(first,next))
    assertFalse(first.copy(window=9).changedSince(first,next))
    val timer=first.positions.first()
    val single=first.copy(positions=listOf(timer))
    assertFalse(single.copy(positions=listOf(timer.copy(text="10:45"))).changedSince(single,next))
  }

  @Test fun bothPlannersSeeTheActualXAndYControlsAndBoundedColumns(){
    for(foreground in listOf(false,true)){
      val before=sample()
      val trail=PageProgress()
      val planner=AgentPlanner{body->
        val messages=body.getJSONArray("messages")
        val state=JSONObject(messages.getJSONObject(1).getString("content"))
        val regions=state.getJSONArray("scrollAreas")
        assertEquals("x",regions.getJSONObject(0).getString("axis"))
        assertEquals("y",regions.getJSONObject(1).getString("axis"))
        assertEquals("""["00:00","11°"]""",regions.getJSONObject(0).getJSONArray("columns").getJSONArray(0).toString())
        assertTrue(messages.getJSONObject(0).getString("content").contains("right"))
        val message=JSONObject().put("content","""{"type":"scroll","id":2}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      val result=planner.decide(JSONObject().put("model","test"),"查看全部时段",listOf(app),app,
        before,emptyList(),false,null,foreground=foreground,trail=trail)
      assertEquals(next,result)
      assertTrue(VisibleNavigation.allowed(before,result,"查看全部时段"))
    }
  }

  @Test fun offlineNavigationCanChooseAnAvailableStripWithoutInventingCoordinates(){
    val result=LocalPageRead.decide("查看更多时段",app,sample(),1,emptyList(),emptyList(),false){
      assertTrue(it.input.contains("2=查看右侧00:00…04:00"))
      "2"
    }
    assertEquals(next,result)
  }

  @Test fun oneColumnDoesNotCompleteTheRangeWhileItsOwnReaderStillAsksForMore(){
    val requirements=JSONArray().put(JSONObject().put("app",1).put("step",1).put("checked",false))
      .put(JSONObject().put("app",2).put("step",2).put("checked",false))
    val planner=AgentPlanner{
      val raw="""{"type":"scroll","id":2,"checks":[{"step":1,"quote":"00:00"},{"step":2,"quote":"other"}]}"""
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",raw))))
    }
    val result=planner.decide(JSONObject().put("model","test"),"查整段数据",listOf(app,TargetApp("b.app","Other")),
      app,sample(),emptyList(),false,null,requirements=requirements)
    assertEquals(listOf(TaskEvidence.Claim(2,"other")),result.checks)
  }

  @Test fun aStructuredSiblingCannotSuppressOcrForAnEmptyRecyclerOnTheSamePage(){
    val page=sample()
    val lower=strip.copy(id=4,bounds="0 370 500 490")
    val both=page.copy(nodes=listOf(outer.copy(role="NestedScrollView"),strip,back,lower,
      lower.copy(id=5,kind="left")))
    assertTrue(NativeRead.structured(page))
    assertFalse(NativeRead.structured(both))
    val cells=page.positions.filter{it.top>=140}.map{it.copy(top=it.top+230,bottom=it.bottom+230)}
    val frame=ScreenReading(500,800,cells)
    val areas=ScrollRegion.describe(both,both.nodes,frame)
    assertFalse(areas.getJSONObject(0).has("ocrSample"))
    assertTrue(areas.getJSONObject(1).has("ocrSample"))
    assertTrue(NativeRead.structured(both.copy(positions=both.positions+cells)))
    assertFalse(NativeRead.structured(both.copy(nodes=both.nodes.reversed())))
  }

  @Test fun preferNativeTextOnlyOnReadableStructuredSurfaces(){
    val page=sample()
    assertTrue(NativeRead.structured(page))
    for(other in listOf(page.copy(hasEditor=true),page.copy(hasDraft=true),page.copy(blocked=true),
      page.copy(searchFeedback=SearchFeedback.LOADING),page.copy(positions=emptyList()),
      page.copy(nodes=listOf(outer)),page.copy(text=listOf("验证码")),page.copy(idleReply=true))){
      assertFalse(NativeRead.structured(other))
    }
    for(type in listOf("scroll","tap")){
      val first=NativeRead.firstCheck(type)
      assertTrue(first<300L)
      val end=first+(1..6).sumOf{checkNotNull(NativeRead.pollDelay(it))}
      assertTrue(end in 2_190L..2_300L)
      assertNull(NativeRead.pollDelay(7))
    }
  }

  @Test fun repeatedPlanningReusesOnlyTheShortCapabilityList(){
    val cache=PlanningCapabilities()
    var loads=0
    fun read(at:Long,locale:String="zh")=cache.read(at,locale){loads++;listOf("files","clock")}
    assertEquals(listOf("files","clock"),read(0))
    repeat(100){read(19_999)}
    assertEquals(1,loads)
    read(20_000)
    read(20_001,"fr")
    read(19_000,"fr")
    assertEquals(4,loads)
    assertThrows(SecurityException::class.java){cache.read(40_001,"fr"){throw SecurityException()}}
    read(40_002,"fr")
    assertEquals(5,loads)
  }

  @Test fun historyRetainsOverlappingColumnsOnceAndNeverLeavesItsTaskOrWindow(){
    val trail=PageProgress()
    for(i in 0..5)trail.progressed(sample(i*4),next,sample(i*4+4))
    fun previous(page:ObservedPage)=JSONObject().also{trail.includeColumns(it,page)}.optJSONArray("priorColumns")
    val data=checkNotNull(previous(sample(24)))
    assertEquals(25,data.length())
    assertEquals("00:00",data.getJSONArray(0).getString(0))
    assertEquals("24:00",data.getJSONArray(24).getString(0))
    assertNull(previous(sample(24).copy(window=9)))
    assertNull(previous(sample()))
    trail.progressed(sample(),next,sample(4))
    trail.clear()
    assertNull(previous(sample(4)))
  }

  @Test fun privateOrAmbiguousControlsNeverGainANewAction(){
    val page=sample()
    val search=strip.copy(id=8,kind="search",role="EditText")
    for(unsafe in listOf(page.copy(hasDraft=true),page.copy(hasEditor=true),page.copy(blocked=true),
      page.copy(nodes=page.nodes+search),page.copy(mathInput="2+2"),page.copy(text=page.text+"验证码"),
      page.copy(text=page.text+"登录"),page.copy(text=page.text+"4111111111111111"))){
      assertFalse(VisibleNavigation.allowed(unsafe,next,"read"))
      assertTrue(ScrollRegion.columns(unsafe,strip).isEmpty())
      assertNull(VisibleNavigation.readScroll(unsafe,next))
    }
    val hidden=page.copy(positions=page.positions+ScreenLine("hidden label",1,140,95,155))
    assertFalse(ScrollRegion.columns(hidden,strip).toString().contains("hidden label"))
    assertNull(VisibleNavigation.readScroll(page.copy(nodes=page.nodes+strip.copy(id=66)),next))
  }

  @Test fun denseListsKeepScrollTargetsAndNeverOverwriteSearch(){
    val targets=ControlTargets<String>(app.packageId,4)
    targets.add(strip.copy(kind="search",role="EditText"),"search")
    repeat(20){targets.add(strip.copy(kind="tap",label="row "+it),"row")}
    targets.add(strip,"horizontal")
    targets.add(outer,"vertical")
    val byKind=targets.nodes.associate{it.kind to targets.targets[it.id]}
    assertEquals("search",byKind["search"])
    assertEquals("horizontal",byKind["right"])
    assertEquals("vertical",byKind["down"])
  }
}
