package app.kivio.agent

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.junit.Assert.*
import org.junit.Test

class PostDateFieldTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在 X 上查 Mira 最新公开帖子"
  private val author="@Mira"
  private val day=LocalDate.now().minusDays(1)
  private val dates=listOf(day.toString(),day.format(DateTimeFormatter.ofPattern("yyyy年M月d日")),
    day.format(DateTimeFormatter.ofPattern("MMM d, uuuu",Locale.ENGLISH)))
  private fun card(vararg fields:String)=ObservedPage(app.packageId,4,emptyList(),fields.toList(),
    rows=listOf(fields.toList()))

  @Test fun compactDaysRequireAnIndependentPublicationField(){
    val body="Mira 今天发布了秋季集市的活动指南。"
    for(age in listOf("1天","2 天","30天")){
      assertEquals(PostEvidence.Source(age,author),PostEvidence.sources(card(author,age,body),goal)[body])
      assertNull(PostEvidence.relativeAgeBounds(age))
    }
    for(p in listOf(card(author,"31天",body),card(author,body,"1天"),card(author,"1天后",body),
        card(author,"Mira 邀请用户连续体验1天。"),card("Calendar","1天",body)))
      assertTrue(p.text.toString(),PostEvidence.sources(p,goal).isEmpty())
  }

  @Test fun visibleNameCanOwnOneCardButAnEllipsisIsNeverAUsername(){
    val name="Lunar Studio"
    val request="在 X 上查看 Lunar Studio 最近的公开帖子"
    val text="新工作室明天下午开放，参观需要提前预约。"
    val first=card(name,"@luna…","1天",text)
    for(p in listOf(first,card(name,"@luna… 1天",text),card(name,"@luna... · 2h",text))){
      val source=PostEvidence.sources(p,request).getValue(text)
      assertEquals(name,source.author)
      assertEquals(if(p===first || "1天" in p.text[1])"1天" else "2h",source.posted)
    }
    assertTrue(PostEvidence.confirmed(request,first,card(name,"@other…","1天",text)).isEmpty())
    for(p in listOf(card("@luna…","2h",text),card("Other","@luna…","1天",text),
        card(name,"@luna…","活动为期1天",text),card(name,"@luna…","1天",text,"@other"),
        card(name,"@luna…","1天",text,"推广"),first.copy(rows=emptyList()),first.copy(hasDraft=true),
        first.copy(rows=first.rows+listOf(listOf(name,"@different","2h",text))))) {
      assertTrue(p.text.toString(),PostEvidence.sources(p,request).isEmpty())
    }
    assertTrue(PostEvidence.sources(first,"$request @luna").isEmpty())
  }

  @Test fun anAgeLabelDoesNotCertifyAnExactPostingMinute(){
    for(label in listOf("1h","1 小时","1小时前","1 hour ago"))
      assertEquals(3600L..7199L,PostEvidence.relativeAgeBounds(label))
    assertEquals(3900L..3959L,PostEvidence.relativeAgeBounds("65m"))
    assertEquals(3L..3L,PostEvidence.relativeAgeBounds("3秒前"))
    for(label in listOf("1mo","1d","昨天","721h","运行2小时","2h 或 3h"))
      assertNull(label,PostEvidence.relativeAgeBounds(label))
  }

  @Test fun theDateMentionedByTheAuthorDoesNotDateThePost(){
    for(date in dates){
      val body="Mira 已宣布 $date 开始的社区活动安排。"
      val row=card(author,body)
      val flat="$author · $body"
      assertTrue(date,PostEvidence.sources(row,goal).isEmpty())
      assertTrue(date,PostEvidence.sources(card(flat),goal).isEmpty())
      assertTrue(date,PostEvidence.sources(card(),goal,flat).isEmpty())
      val tracker=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,row)}
      tracker.acceptDecision(app,row,row,Decision("done",value=body,checks=listOf(TaskEvidence.Claim(1,body))))
      assertEquals(listOf(1),tracker.review(body).missing)
      val version="Mira 于 $date 更新到 v3.2.4。"
      assertEquals("",PostEvidence.sources(card(author,version),"在 X 查 Mira 更新到什么版本了")[version]?.posted)
    }
  }

  @Test fun publicationFieldsSurviveAnotherDateInTheBody(){
    val body="Mira 新公告更正了 2020-01-10 的旧活动规则。"
    for(date in dates){
      val expected=PostEvidence.Source(day.toString(),author)
      assertEquals(expected,PostEvidence.sources(card(author,date,body),goal)[body])
      assertEquals(expected,PostEvidence.sources(card(author,body,"09:30 · $date · 300 次浏览"),goal)[body])
      val flat="$author · $date · $body"
      assertEquals(expected,PostEvidence.sources(card(flat),goal)[flat])
      assertEquals(expected,PostEvidence.sources(card(),goal,flat)[flat])
    }
    assertEquals("2h",PostEvidence.sources(card(author,"2h",body),goal)[body]?.posted)
    val stale=card(author,"Mira 将于 $day 调整活动时间。","2020-01-10")
    assertTrue(PostEvidence.sources(stale,goal).isEmpty())
  }
}
