package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class LocalReadCoverageTest {
  private val app=TargetApp("test.archive","Archives")
  private fun page(vararg text:String)=ObservedPage(app.packageId,6,emptyList(),text.toList())
  private fun read(goal:String,shown:ObservedPage,prior:List<TaskMemory.Source> = emptyList(),
      choose:(LocalQuestion)->String={error("unexpected request: "+it.input)}):Decision{
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,goal)))
    proof.observe(app,shown)
    val d=LocalPageRead.decide(goal,app,shown,1,proof.references(app,shown,prior),prior,false,choose=choose)
    if(d.type=="done"){
      assertFalse(proof.acceptExcerpt(app,shown,shown.copy(text=emptyList()),d))
      assertTrue(proof.acceptExcerpt(app,shown,shown,d))
    }
    return d
  }

  @Test fun unchangedRowsRemainNecessaryButCannotBeRevivedFromMemory(){
    val goal="查看海棠和金桂的库存"
    val prior=listOf(TaskMemory.Source(app,"金桂库存 14"))
    val rows=page("金桂库存 14","杨柳库存 9","海棠库存 0")
    assertEquals(listOf("金桂库存 14","海棠库存 0"),read(goal,rows,prior).checks.map{it.quote})
    assertEquals(PageProgress.EXHAUSTED,read(goal,page("海棠库存 0"),prior).reason)
    val duplicate=page("海棠库存 8","金桂库存 12","金桂库存 10")
    assertEquals(PageProgress.EXHAUSTED,read(goal,duplicate).reason)
  }

  @Test fun numericRowsAreWholeLabelsAndProseNeedsReview(){
    assertEquals("done",read("查询下周空位",page("下周空位 0")).type)
    assertEquals("done",read("查看松涛楼的开门时间",page("松涛楼开门时间：08:15")).type)
    assertEquals("done",read("Read the length of Cedar",page("Cedar length 26.4 m")).type)
    assertEquals("done",read("查周一和周三的班次",page("周三班次 9","周一班次 9")).type)
    for(line in listOf("西楼长度","另一个西楼长度 46","西楼长度 目前未知","西楼长度 40 或 58")){
      var calls=0
      val d=read("查看西楼长度",page(line)){calls++;"否"}
      assertEquals(line,"ask",d.type)
      assertEquals(line,PageProgress.Recovery.UNVERIFIED,PageProgress().resolveAsk(d,false))
      assertEquals(1,calls)
    }
    assertEquals(PageProgress.Recovery.ASK,PageProgress().resolveAsk(
      read("查看开放安排",page("请先登录后查看")){"否"},false))
  }

  @Test fun aWrongOwnerCanOnlySuggestAChangeOfScope(){
    val menu=Control(17,"全部校区","Button","list",false,"0 0 180 84","tap")
    val shown=page("南区剩余名额 18").copy(nodes=listOf(menu))
    val goal="查北区剩余名额"
    val calls=mutableListOf<String>()
    val d=read(goal,shown){calls.add(it.input);"1"}
    assertEquals(17,d.id)
    assertTrue(calls.single().contains("北区剩余名额"))
    assertFalse(calls.single().contains("18"))
    assertEquals(PageProgress.EXHAUSTED,read(goal,shown){"0"}.reason)
    assertEquals(PageProgress.EXHAUSTED,read(goal,shown.copy(nodes=listOf(menu.copy(key="delete")))).reason)
  }

  @Test fun methodIsOnlyAnOptionOnTheCurrentFilteredMenu(){
    val first=Control(72,"Library","Button","catalog",false,"0 0 180 84","tap")
    val second=first.copy(id=19,label="Returns",bounds="0 90 180 180")
    val hidden=first.copy(id=3,label="Home",selected=true)
    val duplicate=first.copy(id=9,label="Other")
    val list=page().copy(nodes=listOf(hidden,first,duplicate,duplicate.copy(id=14),second))
    val content=org.json.JSONObject("""{"visibleSteps":[{"move":1,"id":72},{"move":2,"id":19}]}""")
    val chosen=mutableListOf<Int>()
    fun readWith(answer:String,expected:Int?,current:ObservedPage=list):Decision{
      var calls=0
      val decision=LocalPageRead.decide("查看归还日期",app,current,1,emptyList(),emptyList(),false,
        readHint={AppReading.Offer(content,2){_,id->chosen.add(id)}}){question->
          calls++
          if(expected==null)assertFalse(question.input.contains("历史参考"))
          else assertTrue(question.input,question.input.contains("第${expected}项"))
          assertFalse(question.input.contains("Home") || question.input.contains("Other"))
          answer
        }
      assertEquals(1,calls)
      return decision
    }
    assertEquals(72,readWith("1",2).id)
    assertEquals("ask",readWith("0",2).type)
    assertEquals(72,readWith("1",null,list.copy(nodes=listOf(first))).id)
    assertTrue(chosen.isEmpty())
    assertEquals(19,readWith("2",2).id)
    assertEquals(19,readWith("1",1,list.copy(nodes=listOf(second,first))).id)
    assertEquals(listOf(19,19),chosen)
  }

  @Test fun aMatchingPrefixCannotRetargetTheSelectedControlOrOverrideZero(){
    val a=Control(10,"南码头","Button","port",false,"0 0 180 84","tap")
    val b=a.copy(id=11,label="北码头",bounds="0 90 180 180")
    val list=page().copy(nodes=listOf(a,b))
    val goal="查询北码头水位"
    assertEquals(10,read(goal,list){"1"}.id)
    assertEquals(11,read(goal,list){"2"}.id)
    assertEquals("ask",read(goal,list){"0"}.type)
    assertEquals("ask",read(goal,list){"99"}.type)
    assertEquals(10,read(goal,list.copy(nodes=listOf(a,b.copy(key="delete")))){"1"}.id)
    assertEquals(10,read("不要查北码头水位",list){"1"}.id)
    assertEquals(10,read("查询南码头和北码头的水位",list){"1"}.id)
  }
}
