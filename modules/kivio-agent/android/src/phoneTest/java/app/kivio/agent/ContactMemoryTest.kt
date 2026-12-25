package app.kivio.agent

import app.kivio.agent.ContactTransfer.*
import org.junit.Assert.*
import org.junit.Test

/** Synthetic rows and receipt transitions only. No Android transport. */
class ContactMemoryTest {
  private val channels=listOf(MessageChannel.QQ,MessageChannel.WECHAT)
  private val one=Contact("青禾","摄影组",60,Source("contact"))
  private val other=one.copy(description="工作室",top=152,source=Source("other"))
  private val request=MessageRequest(one.name,"画册整理好了",channel=MessageChannel.QQ,learnChoice=true)
  private val field=Page(5,searchText="",field=Source("query"))
  private fun result(rows:List<Contact>)=field.copy(searchText=one.name,contacts=rows)
  private fun ContactTransfer.settle(page:Page):Command{
    repeat(16){val action=next(page);if(action.job!=Job.WAIT)return action}
    error("contact list never settled")
  }
  private fun survey(row:Contact,detail:String=""):ContactTransfer{
    val task=request.copy(surface="background",searchApps=channels,detail=detail,fromMemory=true)
    return ContactTransfer(task){it}.apply{
      previous={0}
      assertEquals(Job.QUERY,next(field).job)
      assertEquals(Job.REVIEW,settle(result(listOf(row))).job)
      assertFalse(sent)
    }
  }
  private fun state(session:ContactTransfer,page:Page)=ContactReasoning.state("请联系青禾",session,page,
    ObservedPage(request.packageId,5,emptyList(),emptyList()),emptyList())

  @Test fun noOcrRecentOrContradictoryRowCanEndTheSearchInQQ(){
    for(session in listOf(survey(one.copy(visual=true)),survey(one.copy(source=null)),
        survey(one.copy(description="")),survey(one,other.description))){
      val search=ContactSurvey(channels)
      search.add(session)
      assertEquals(MessageChannel.WECHAT,search.pending)
      assertNull(search.automatic)
      assertNull(session.userPick)
      assertFalse(session.sent)
    }
    val live=survey(one)
    val search=ContactSurvey(channels)
    search.add(live)
    assertNull(search.pending)
    assertEquals(MessageChannel.QQ,search.automatic?.app)
    assertFalse(live.sent)
  }

  @Test fun rowRankingRequiresCurrentEvidenceAndTheRequestedRemark(){
    val task=ContactTransfer(request.copy(fromMemory=true)){it}
    task.previous={0}
    assertEquals(1,state(task,result(listOf(one))).getInt("rememberedRow"))
    for(bad in listOf(one.copy(visual=true),one.copy(recent=true),one.copy(source=null),one.copy(description=""))){
      assertFalse(state(task,result(listOf(bad))).has("rememberedRow"))
    }
    assertFalse(state(task,result(listOf(one)).copy(unreadableContacts=true)).has("rememberedRow"))
    assertFalse(state(task,result(listOf(one,one.copy(source=Source("clone"))))).has("rememberedRow"))
    assertFalse(state(task,result(listOf(one,other.copy(source=one.source)))).has("rememberedRow"))
    val qualified=ContactTransfer(request.copy(detail=other.description)){it}
    qualified.previous={0}
    assertFalse(state(qualified,result(listOf(one,other))).has("rememberedRow"))
    qualified.previous={1}
    assertEquals(2,state(qualified,result(listOf(one,other))).getInt("rememberedRow"))
    qualified.requireUpdatedChoice()
    assertFalse(state(qualified,result(listOf(one,other))).has("rememberedRow"))
  }

  @Test fun verifiedSelectionSurvivesReopeningAndReorderingWithoutSendingAgain(){
    val query="a".repeat(64)
    val selected="b".repeat(64)
    val alternative="c".repeat(64)
    val scope="profile/QQ/project"
    val now=1_800_000_000_000L
    val memory=Recall.Book(null,now)
    val pending=ChoiceReceipt(scope,3L)
    val first=ContactTransfer(request.copy(check=MessageCheck())){it}
    val list=result(listOf(one,other))
    assertEquals(Job.QUERY,first.next(field).job)
    assertEquals(Job.REVIEW,first.settle(list).job)
    assertTrue(first.select(0))
    assertEquals(Job.CONTACT,first.next(list).job)
    val chat=Page(6,title=one.name,editor="",field=Source("compose"))
    assertEquals(Job.WRITE,first.settle(chat).job)
    assertEquals(Job.SEND,first.settle(chat.copy(editor=request.content,send=true)).job)
    assertNull(first.verifiedContact)
    assertEquals(Job.DONE,first.settle(chat.copy(outgoing=1)).job)
    assertEquals(one,first.verifiedContact)
    pending.stage(query,selected)
    assertTrue(memory.noChoices)
    pending.finish(scope,3L,first.verifiedSend,memory::rememberChoice)
    val reopened=Recall.Book(memory.encoded(),now+1000)
    val next=ContactTransfer(request.copy(fromMemory=true,check=MessageCheck())){it}
    next.previous={rows->if(!reopened.known(query))null else reopened.suggested(query,
      rows.map{if(it.name==one.name && it.description==one.description)selected else alternative})}
    val reordered=result(listOf(other,one.copy(top=210,source=Source("live"))))
    assertEquals(Job.QUERY,next.next(field).job)
    assertEquals(2,state(next,reordered).getInt("rememberedRow"))
    assertEquals(Job.REVIEW,next.settle(reordered).job)
    assertNull(next.userPick)
    assertFalse(next.sent)
    assertFalse(memory.encoded().contains(one.name))
    assertFalse(memory.encoded().contains(request.content))
    reopened.forget("friends")
    assertFalse(state(next,reordered).has("rememberedRow"))
    assertNotEquals(request.channel.memoryKey,LookupTarget("contact",one.name).memoryKey(request.packageId))
    assertNotEquals(request.channel.memoryKey,MessageChannel.WECHAT.memoryKey)
  }
}
