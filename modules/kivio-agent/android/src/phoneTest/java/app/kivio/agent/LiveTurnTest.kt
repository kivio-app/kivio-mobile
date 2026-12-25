package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class LiveTurnTest {
  @Test fun onlySpokenDraftsFollowTheLatestCorrection(){
    val start="请帮我查一下周末从上海出发去 Beijing 的早班车 🚄"
    val correction="$start，改成下午"
    assertTrue(OrbMode.LISTEN.followsTail(start))
    assertTrue(OrbMode.LISTEN.followsTail(correction))
    assertTrue(OrbMode.SEND.followsTail(correction))
    for(mode in listOf(OrbMode.SPEAK,OrbMode.WORK,OrbMode.WAIT)){
      assertFalse(mode.followsTail(correction))
    }
  }
  @Test fun blankDraftsRestoreTheStartOfTheListeningAndSendingHints(){
    assertTrue(OrbMode.LISTEN.followsTail("正在听"))
    // The next listen can show the same text as a hint, with no transcript.
    assertFalse(OrbMode.LISTEN.followsTail(""))
    assertFalse(OrbMode.SEND.followsTail("  "))
    assertTrue(OrbMode.LISTEN.followsTail("Actually, make that Saturday"))
  }
  @Test fun liveListeningIsFiniteAndUserCanResume(){
    val turn=LiveTurn(0)
    assertTrue(turn.canListen(0,false))
    turn.silence(500)
    assertFalse(turn.canListen(610,false))
    assertTrue(turn.canListen(1210,false))
    turn.silence(1300);turn.silence(2600)
    assertFalse(turn.canListen(7000,true))
    assertFalse(turn.muted)
    turn.touch(7100)
    assertTrue(turn.canListen(7100,false))
    assertFalse(turn.canListen(53_000,true))
    turn.touch(53_100)
    turn.pause()
    assertTrue(turn.muted)
    assertFalse(turn.canListen(53_200,true))
    turn.touch(54_000)
    assertFalse(turn.muted)
  }
  @Test fun onlyOverlapOnEchoControlledInput(){
    val turn=LiveTurn(100)
    turn.speak("这是第 1 步，开始计算。",100)
    assertFalse(turn.canListen(220,false))
    assertTrue(turn.canListen(220,true))
    assertTrue(turn.echo("这是第1步开始计算!",280))
    assertTrue(turn.echo("开始计算",320))
    assertFalse(turn.echo("先给我看一下草稿",400))
    turn.finished(1000)
    assertFalse(turn.canListen(1100,false))
    assertTrue(turn.canListen(1520,false))
    assertFalse(turn.echo("开始计算",3000))
  }
  @Test fun aCorrectionMayQuoteTheWholeAnswer(){
    val turn=LiveTurn(0)
    turn.speak("81。",0)
    assertTrue(turn.echo("81",320))
    assertFalse(turn.echo("81改成82",410))
    turn.speak("我会打开计算器",500)
    assertFalse(turn.echo("我会打开计算器，然后呢",540))
  }
  @Test fun interruptResumesAndProgressIsRateLimited(){
    val turn=LiveTurn(0)
    assertTrue(turn.report("1",80))
    assertFalse(turn.report("1",14_100))
    turn.speak("opening app",14_300)
    assertFalse(turn.report("2",14_800))
    assertTrue(turn.echo("Opening APP.",15_050))
    turn.interrupted(15_200)
    assertTrue(turn.canListen(15_200,false))
    assertTrue(turn.report("2",15_820))
    assertFalse(turn.report("3",18_020))
  }
  @Test fun verifiedEquationsAreShortAndPronounceable(){
    val reply=OverlayReply("9×9 = 81 · 已在 Calculator 核对",complete=true,receipts=listOf(
      OverlayReply.Entry("calculate","","","done","","Calculator")))
    assertEquals("9×9 = 81",LiveTurn.result(reply))
    assertEquals("9 乘以 9 等于 81",LiveTurn.spoken(LiveTurn.result(reply),false))
    assertEquals("81 divided by 9 equals 9",LiveTurn.spoken("81÷9 = 9",true))
    assertEquals(reply.raw,LiveTurn.result(reply.copy(complete=false)))
    assertEquals("result 2+1",LiveTurn.spoken("result 2+1",false))
    assertEquals("9×9 = 81。保留其他结果",LiveTurn.result(reply.copy(raw=reply.raw+"\n保留其他结果")))
  }
  @Test fun speakConciseProseInsteadOfLinksTablesOrCode(){
    val line="**结果** 42。\n| 日期 | 销量 |\n[来源](https://example.org/hidden)\n\u0060\u0060\u0060sh\necho abc\n\u0060\u0060\u0060"
    assertEquals("结果 42。 来源",LiveTurn.excerpt(line))
    assertEquals("先做第一件事。",LiveTurn.excerpt("先做第一件事。然后让我们接着来做下一件事情。",12))
    val result=LiveTurn.excerpt("abcdef💡ghijk",7)
    assertFalse(result.last().isHighSurrogate())
  }
  @Test fun largeFailedCardsAndTablesDoNotHideOrLeakIntoSpeech(){
    val end="结论为 12.50 元。"
    for(marker in listOf("```","~~~~")){
      val raw=marker+"kivio\n"+"""{"type":"bad","url":"https://example.org","data":""""+"x".repeat(8000)+"\"}\n\n"+end
      val parsed=MobilePresentation.present(raw)
      assertEquals(end,LiveTurn.excerpt(parsed.body))
      assertEquals(end,LiveTurn.result(OverlayReply(parsed.body)))
    }
    val table="| 名称 | 版本 |\n| --- | --- |\n"+("| "+"x".repeat(90)+" | 2 |\n").repeat(40)
    assertEquals(end,LiveTurn.excerpt(table+end))
    assertEquals("摘要 结论为 12.50 元。",LiveTurn.result(OverlayReply("摘要",after=end)))
  }
  @Test fun speechUsesVisibleNumericPointOnlyWhenThereIsNoProse(){
    val chart=MobilePresentation.Visual("line","净额",listOf(
      MobilePresentation.Item("甲",1000),MobilePresentation.Item("乙",-2.5)),"¥")
    val reply=OverlayReply("",visual=chart,selected=OverlayReply.stateFor(chart))
    assertEquals("净额 乙 -¥2.5",LiveTurn.result(reply))
    assertEquals("净额 甲 ¥1000",LiveTurn.result(reply.copy(selected=reply.selected.copy(index=0))))
    assertEquals("正文 来源",LiveTurn.result(reply.copy(raw="正文",after="[来源](https://example.org)")))
  }
}
