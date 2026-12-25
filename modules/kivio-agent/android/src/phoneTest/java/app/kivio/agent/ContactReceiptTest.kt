package app.kivio.agent

import app.kivio.agent.ContactTransfer.*
import app.kivio.agent.ContactReceipt.Read
import app.kivio.agent.ContactReceipt.Sample
import org.junit.Assert.*
import org.junit.Test

class ContactReceiptTest {
  private val text="明天九点见！"
  private val region=listOf(0,100,1000,1500)
  private val chat=Page(7,title="小安",editor="",field=Source("chat"))
  private val ready=chat.copy(editor=text,send=true,submit=Source("button"))
  private val search=Page(4,searchText="小安",contacts=listOf(Contact("小安")))
  private val bubble=ScreenLine(text,540,1100,850,1150)
  private val same=Sample(1,last=true)
  private fun before(surface:String="visible",baseline:Sample?=Sample(0)):ContactTransfer{
    val run=ContactTransfer(MessageRequest("小安",text,channel=MessageChannel.QQ,surface=surface)){it}
    assertEquals(Job.SEARCH,run.next(Page(1,searchButton=true)).job)
    assertEquals(Job.QUERY,run.next(Page(4,searchText="")).job)
    repeat(2){assertEquals(Job.WAIT,run.next(search).job)}
    assertEquals(Job.CONTACT,run.next(search).job)
    assertEquals(Job.WAIT,run.next(chat).job)
    assertNull(run.receiptRead(chat,region))
    assertEquals(Job.WRITE,run.next(chat).job)
    assertEquals(Job.WAIT,run.next(ready).job)
    assertEquals(Read.BEFORE,run.receiptRead(ready,region))
    run.receipt.accept(Read.BEFORE,baseline)
    assertNull(run.receiptRead(ready,region))
    if(baseline==null || !baseline.reliable || baseline.pending || baseline.blocked){
      assertEquals(Job.WAIT,run.next(ready).job)
      assertEquals(Read.BEFORE,run.receiptRead(ready,region))
      run.receipt.accept(Read.BEFORE,baseline)
    }
    assertEquals(Job.SEND,run.next(ready).job)
    assertTrue(run.sent)
    assertTrue(run.checkingReceipt)
    return run
  }

  private fun after(run:ContactTransfer,sample:Sample){
    assertEquals(Job.WAIT,run.next(chat).job)
    assertEquals(Read.AFTER,run.receiptRead(chat,region))
    run.receipt.accept(Read.AFTER,sample)
  }

  @Test fun stoppingADraftOrAnUnverifiedSendPreservesTheActualOutcome(){
    for(text in listOf("取消","别发了","不要发送","取消发送","Don't send."))assertTrue(cancelsTask(text))
    for(text in listOf("改为明晚","他没说别发了","别发错人","不要发送附件"))assertFalse(cancelsTask(text))
    val draft=ContactTransfer(MessageRequest("小安",text,channel=MessageChannel.QQ,surface="background")){it}
    assertEquals("已停止 · 未发送",ContactDelivery.outcome(draft,"已停止",false))
    val attempted=before("background")
    val outcome=ContactDelivery.outcome(attempted,"已停止",false)
    assertTrue(outcome.contains("未核实") && !outcome.contains("未发送"))
    assertEquals("unverified",ContactDelivery.status(attempted))
    assertNotEquals(Job.SEND,attempted.next(ready).job)
  }

  @Test fun eachSurfaceReadsBeforeClickThenWaitsForTwoMatchingNewBubbles(){
    for(surface in listOf("visible","background")){
      val run=before(surface)
      assertEquals(Job.WAIT,run.next(ready).job)
      assertNull(run.receiptRead(ready,region))
      after(run,same)
      assertFalse(run.receipt.confirmed)
      after(run,same)
      assertTrue(run.receipt.confirmed)
      assertEquals(Job.DONE,run.next(chat).job)
      assertEquals(Job.STOP,run.next(ready).job)
      assertFalse(run.checkingReceipt)
    }
  }

  @Test fun aLayoutPassAfterSendMayHideTheFieldOrToolbar(){
    val run=before()
    for(page in listOf(chat.copy(title=null),chat.copy(field=null,editor=null))){
      assertEquals(Job.WAIT,run.next(page).job)
      assertNull(run.receiptRead(page,region))
    }
    after(run,same)
    after(run,same)
    assertEquals(Job.DONE,run.next(chat).job)
  }

  @Test fun slightHistoryJitterDoesNotStrandTwoIndependentlyConfirmedReads(){
    for(surface in listOf("visible","background")){
      val run=before(surface)
      fun observed(offset:Int)=chat.copy(timeline=ReceiptTrack(region,emptyList(),
        listOf(listOf(112,314+offset,236,350+offset))))
      repeat(2){i->
        val page=observed(i)
        assertEquals(Job.WAIT,run.next(page).job)
        assertEquals(Read.AFTER,run.receiptRead(page,region))
        run.receipt.accept(Read.AFTER,same)
      }
      assertTrue(run.receipt.confirmed)
      assertEquals(Job.WAIT,run.next(observed(70)).job)
      assertEquals(Job.DONE,run.next(observed(71)).job)
      assertEquals(Job.STOP,run.next(ready).job)
    }
  }

  @Test fun aReceiptReadDoesNotAcceptChangedIdentityStateDirectionOrRows(){
    val track=ReceiptTrack(region,listOf(listOf(520,1100,850,1150)),listOf(listOf(112,314,236,350)))
    val old=chat.copy(timeline=track,outgoing=1)
    val now=old.copy(timeline=track.copy(landmarks=listOf(listOf(112,315,236,351))))
    assertTrue(now.sameReceiptPage(old))
    for(other in listOf(now.copy(window=42),now.copy(title="另一人"),now.copy(field=Source("other")),
        now.copy(editor=text),now.copy(outgoing=0),now.copy(outgoingPending=true),now.copy(outgoingCurrent=false),
        now.copy(failed=true),now.copy(timeline=null),now.copy(timeline=track.copy(matches=emptyList())),
        now.copy(timeline=track.copy(landmarks=emptyList())),
        now.copy(timeline=track.copy(matches=listOf(listOf(120,1100,450,1150)))))){
      assertFalse(old.sameReceiptPage(other))
    }
  }

  @Test fun accessibilityCanConfirmWithoutAnImageAndNeverRepeatsTheSend(){
    val run=before(baseline=null)
    val observed=chat.copy(outgoing=1)
    assertEquals(Job.WAIT,run.next(observed).job)
    assertNull(run.receiptRead(observed,region))
    assertEquals(Job.DONE,run.next(observed).job)
    assertFalse(run.receipt.compared)
    assertEquals(Job.STOP,run.next(ready).job)
  }

  @Test fun nativeOutgoingTextDoesNotOverrideAnIconOrAPendingVisualState(){
    for(surface in listOf("visible","background")){
      val page=chat.copy(outgoing=1)
      val run=before(surface)
      assertEquals(Job.WAIT,run.next(page).job)
      assertEquals(Read.AFTER,run.receiptRead(page,region))
      run.receipt.accept(Read.AFTER,Sample(0,blocked=true))
      assertEquals(Job.STOP,run.next(page).job)
      assertEquals("failed",ContactDelivery.status(run))
      assertFalse(run.verifiedSend)
      val delayed=before(surface)
      assertEquals(Job.WAIT,delayed.next(page).job)
      assertEquals(Read.AFTER,delayed.receiptRead(page,region))
      delayed.receipt.accept(Read.AFTER,Sample(0,pending=true))
      assertEquals(Job.WAIT,delayed.next(page).job)
      assertEquals(Job.WAIT,delayed.next(page).job)
      assertEquals(Read.AFTER,delayed.receiptRead(page,region))
      delayed.receipt.accept(Read.AFTER,same)
      assertEquals(Job.DONE,delayed.next(page).job)
    }
  }

  @Test fun aFailureInAnotherConversationIsNotTheResultOfThisSend(){
    for(other in listOf(chat.copy(window=74),chat.copy(title="小满"),chat.copy(field=Source("different")),
      chat.copy(editor=null,field=null))){
      val run=before()
      assertEquals(Job.STOP,run.next(other.copy(failed=true)).job)
      assertEquals("unverified",ContactDelivery.status(run))
      assertFalse(run.receipt.blocked)
      assertEquals(Job.STOP,run.next(ready).job)
    }
  }

  @Test fun aBlankPreSendFrameNeedsASecondReadOfTheSameRegion(){
    fun empty()=Sample(0).apply{emptyFrame=true}
    for(second in listOf(region,region.dropLast(1)+1100)){
      val r=ContactReceipt()
      r.accept(r.plan(false,region,1)!!,empty())
      assertTrue(r.retryBefore(2))
      r.accept(r.plan(false,second,2)!!,empty())
      assertEquals(if(region==second)Read.AFTER else null,r.plan(true,second,1))
    }
  }

  @Test fun aShrinkingHistoryCanClipOldRowsButCannotSilentlyChangeTheDraft(){
    val old=ContactReceipt.inspect(listOf(bubble.copy(top=125,bottom=175)),region,text)
    val short=region.dropLast(1)+940
    val clipped=ContactReceipt.inspect(emptyList(),short,text)
    for(unsafe in listOf(false,true)){
      val run=ContactTransfer(MessageRequest("小安",text,channel=MessageChannel.QQ)){it}
      assertEquals(Job.SEARCH,run.next(Page(1,searchButton=true)).job)
      assertEquals(Job.QUERY,run.next(Page(4,searchText="")).job)
      repeat(2){assertEquals(Job.WAIT,run.next(search).job)}
      assertEquals(Job.CONTACT,run.next(search).job)
      val full=chat.copy(outgoing=1,timeline=old.track)
      assertEquals(Job.WAIT,run.next(full).job)
      assertEquals(Job.WRITE,run.next(full).job)
      val now=ready.copy(timeline=clipped.track)
      if(unsafe){
        assertEquals(Job.STOP,run.next(now.copy(timeline=ContactReceipt.inspect(emptyList(),region,text).track)).job)
        assertFalse(run.sent)
        continue
      }
      assertEquals(Job.WAIT,run.next(now).job)
      assertEquals(Read.BEFORE,run.receiptRead(now,short))
      run.receipt.accept(Read.BEFORE,clipped)
      assertEquals(Job.SEND,run.next(now).job)
      repeat(2){assertEquals(Job.WAIT,run.next(full).job)}
      val added=ContactReceipt.inspect(listOf(bubble.copy(top=125,bottom=175),bubble),region,text)
      val incoming=chat.copy(outgoing=2,timeline=added.track)
      assertEquals(Job.WAIT,run.next(incoming).job)
      assertEquals(Job.DONE,run.next(incoming).job)
    }
  }

  @Test fun resurfacedHistoryAndPendingDeliveryDoNotCountAsNewOutgoingMessages(){
    for(page in listOf(chat.copy(outgoing=1,outgoingCurrent=false),chat.copy(outgoing=1,outgoingPending=true))){
      val run=before()
      repeat(12){
        assertTrue(run.next(page).job in setOf(Job.WAIT,Job.STOP))
        val read=run.receiptRead(page,region)
        // An accessibility count increase with an older match triggers
        // a second opinion, never success based on that count alone.
        if(read!=null){
          assertFalse(page.outgoingPending)
          assertEquals(Read.AFTER,read)
          run.receipt.accept(read,same.copy(last=false))
        }
      }
      assertEquals(Job.STOP,run.next(chat.copy(outgoing=1)).job)
    }
    val waiting=before()
    repeat(2){assertEquals(Job.WAIT,waiting.next(chat.copy(outgoing=1,outgoingPending=true)).job)}
    assertEquals(Job.WAIT,waiting.next(chat.copy(outgoing=1)).job)
    assertEquals(Job.DONE,waiting.next(chat.copy(outgoing=1)).job)
  }

  @Test fun oldOrLeftBubblesDelayedStatusAndUnreadableBaselinesNeverConfirm(){
    val incoming=ContactReceipt.inspect(listOf(bubble.copy(left=100,right=360)),region,text)
    assertEquals(0,incoming.matches)
    for((baseline,seen) in listOf(same to same,Sample(0) to incoming,null to same,
      Sample(0,pending=true) to same,Sample(0,reliable=false) to same,Sample(0) to same.copy(last=false),
      Sample(0) to same.copy(pending=true),Sample(0) to same.copy(reliable=false))){
      val run=before(baseline=baseline)
      var reads=0
      repeat(20){
        val action=run.next(chat)
        assertTrue(action.job==Job.STOP || action.job==Job.WAIT)
        run.receiptRead(chat,region)?.let{step->
          assertEquals(Read.AFTER,step)
          run.receipt.accept(step,seen)
          reads++
        }
      }
      assertTrue(reads<=3)
      assertFalse(run.receipt.confirmed)
      assertEquals(Job.STOP,run.next(ready).job)
    }
  }

  @Test fun staleFrameChangedIdentityAndExplicitFailureOverrideAProvisionalObservation(){
    for(page in listOf(chat.copy(field=Source("other")),chat.copy(title="小徐"),chat.copy(window=23),
        chat.copy(editor="new draft"),chat.copy(failed=true,outgoing=1))){
      val run=before()
      after(run,same)
      assertNull(run.receiptRead(page,region))
      assertEquals(Job.STOP,run.next(page).job)
      assertEquals(Job.STOP,run.next(ready).job)
    }
    val failed=before()
    after(failed,same)
    after(failed,Sample(0,blocked=true))
    assertEquals(Job.STOP,failed.next(chat).job)
    assertTrue(failed.receipt.blocked)
    assertFalse(failed.receipt.confirmed)
  }

  @Test fun linesAndDescriptionsMustBeInTheChatAndAligned(){
    fun inspect(vararg lines:ScreenLine)=ContactReceipt.inspect(lines.toList(),region,text)
    val a=bubble.copy(text="明天",right=645)
    val b=bubble.copy(text="九点见！",left=650)
    assertEquals(same,inspect(a,b))
    assertEquals(same,inspect(a,b.copy(top=1160,bottom=1210,left=540)))
    assertEquals(same,inspect(bubble,bubble.copy(left=531,right=900)))
    assertEquals(same,inspect(bubble.copy(text="明天\n九点见！")))
    assertEquals(0,inspect(bubble.copy(top=1510,bottom=1550),bubble.copy(top=30,bottom=65)).matches)
    assertEquals(0,inspect(a,b.copy(top=1280,bottom=1330)).matches)
    assertFalse(inspect(bubble,bubble.copy(text="其他消息",top=1250,bottom=1290)).last)
    assertTrue(inspect(bubble,a.copy(text="发送中…")).pending)
    assertTrue(inspect(bubble,a.copy(text="消息发送失败")).blocked)
    assertTrue(inspect(bubble,a.copy(text="Failed to send")).blocked)
    assertFalse(inspect(bubble,a.copy(text="Sending letters home")).blocked)
  }

  @Test fun softWrapComparesPunctuationAfterJoiningAndOnlyWarnsOnPossibleStatus(){
    val split=listOf(ScreenLine("你好!这是用 Kivio",446,1297,874,1350),
      ScreenLine("发的消息。",460,1362,674,1413))
    val box=listOf(0,180,1080,1644)
    val expected="你好！这是用 Kivio 发的消息。"
    assertEquals(Sample(1,last=true),ContactReceipt.inspect(split,box,expected,true))
    assertEquals(0,ContactReceipt.inspect(split,box,expected.replace("!","").replace("！",""),true).matches)
    assertEquals(0,ContactReceipt.inspect(split,box,expected.replace("Kivio","Kivi0"),true).matches)
    assertTrue(ContactReceipt.possibleError("发送先败"))
    assertFalse(ContactReceipt.possibleError("发送成功"))
    assertFalse(ContactReceipt.possibleError("发送失败还有别的原因"))
    assertFalse(ContactReceipt.inspect(split+ScreenLine("发送先败",702,1451,882,1495),box,expected,true).blocked)
  }

  @Test fun noFuzzyWordOrDigitChangesWhenComparingOcr(){
    fun ocr(value:String)=ContactReceipt.inspect(listOf(bubble.copy(text=value)),region,text,true)
    assertEquals(same,ocr("明天 九点见"))
    assertEquals(0,ocr("明天十点见！").matches)
    assertEquals(0,ocr("明天九点半见！").matches)
    assertEquals(0,ContactReceipt.inspect(listOf(bubble.copy(text="8:15")),region,"8:16",true).matches)
  }
}
