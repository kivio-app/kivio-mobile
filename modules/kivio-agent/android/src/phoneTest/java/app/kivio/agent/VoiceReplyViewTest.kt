package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class VoiceReplyViewTest {
  @Test fun onlyTheDisplayedAnswerCanOpenItsNumberedSourceDirectly(){
    val address="https://docs.acme.dev/changelog"
    val reply=OverlayReply("Read $address",mapOf(address to "[1] docs.acme.dev"))
    assertTrue(voiceDirectLink(reply,reply,address))
    assertFalse(voiceDirectLink(null,reply,address))
    assertFalse(voiceDirectLink(reply.copy(),reply,address))
    assertFalse(voiceDirectLink(reply,reply,"$address/fake"))
    val legacy=OverlayReply(address,mapOf(address to "GitHub"))
    assertFalse(voiceDirectLink(legacy,legacy,address))
    assertTrue(legacy.footnotes().isEmpty())
    assertFalse(legacy.compact().links.single().footnote)
  }
  @Test fun streamingAndSavedRepliesUseSameTableAndIsolateUnknownCards(){
    val table="| 名 | 版本 |\n| --- | --- |\n| A | 12.5 |"
    val card="~~~Kivio\n{\"type\":\"action\",\"url\":\"https://example.org\"}\n~~~"
    val raw="$table\n\n$card\n\n**结论**"
    val blocks=voiceReplyBlocks(raw,true)
    assertEquals(voiceReplyBlocks(raw,false),blocks)
    assertTrue(blocks.first() is ReplyBlocks.Table)
    assertEquals("Kivio",(blocks[1] as ReplyBlocks.Code).language)
    assertEquals(ReplyBlocks.Text("**结论**"),blocks.last())
  }
  @Test fun normalStreamingTextAndNestedExamplesKeepTheOriginalRenderingPath(){
    val raw="~~~~md\n```kivio\n{}\n```\n~~~~\n\n[来源](https://example.org)"
    assertEquals(listOf(ReplyBlocks.Text(raw)),voiceReplyBlocks(raw,true))
    assertEquals("md",(voiceReplyBlocks(raw,false).first() as ReplyBlocks.Code).language)
  }
}
