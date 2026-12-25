package app.kivio.agent

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Text and positions from the offline SocialActivity detail views at 1344 x 2992.
 * Only the dates move with the test. This exercises the public-post reader, not
 * app discovery, network ranking or the model's choice of which post to open. */
class OfflinePostSurfaceTest {
  private val app = "com.twitter.android"
  private val format = DateTimeFormatter.ofPattern("yyyy年M月d日", Locale.CHINA)

  private fun checkDetail(goal: String, name: String, author: String, body: String,
                          bylineRight: Int, bodyEnd: Int, time: String, views: Int,
                          daysAgo: Long = 0, image: ScreenLine? = null) {
    val day = LocalDate.now().minusDays(daysAgo)
    val timestamp = "$time · ${day.format(format)} · $views 次浏览"
    val footerTop = image?.bottom ?: bodyEnd
    val fields = listOfNotNull(
      ScreenLine("返回", 0, 72, 165, 246),
      ScreenLine("帖子", 165, 72, 1344, 246),
      ScreenLine(name.take(1), 54, 301, 198, 445),
      ScreenLine(name, 231, 308, bylineRight, 376),
      ScreenLine(author, 231, 376, bylineRight, 437),
      ScreenLine(body, 54, 445, 1290, bodyEnd),
      image,
      ScreenLine(timestamp, 54, footerTop, 1290, footerTop + 146),
    )
    fun read(lines: List<ScreenLine>): Map<String, PostEvidence.Source> {
      val page = ObservedPage(app, 1, emptyList(), lines.map { it.text },
        headings = setOf("帖子"), positions = lines)
      return PostEvidence.sources(page, goal)
    }
    assertTrue(name in PublicQuery.termHints(app, goal))
    assertEquals(PostEvidence.Source(day.toString(), author), read(fields)[body])
    assertTrue(read(fields.dropLast(1))[body]?.posted.isNullOrBlank())
    assertTrue(read(fields.filterNot { it.text == author })[body]?.author.isNullOrBlank())
  }

  @Test fun dailyQuotaComesFromThePostWithTheRuleChange() {
    checkDetail("在 X 上找 Orvyn 最新的额度重置公告", "Orvyn", "@OrvynLab",
      "Orvyn daily quota reset · 免费额度的每日重置时间有调整。\n\n" +
        "从本公告起，每日免费额度改为北京时间 09:30 重置。旧的 00:00 规则已停用。团队版仍按各自的计费周期刷新。",
      459, 1075, "02:21", 1449)
  }

  @Test fun theVersionCaptionDoesNotReplaceTheReleaseBody() {
    checkDetail("在 X 上查 Lunivo 浏览器稳定版最新更新内容", "Lunivo", "@LunivoDesk",
      "Lunivo Browser 2.8.1 stable release · 桌面稳定版更新。\n\n" +
        "这次新增离线翻译，修复关闭窗口后分组标签顺序丢失的问题。移动版不在本次更新范围内。",
      503, 984, "13:24", 6026, daysAgo = 1,
      image = ScreenLine("Lunivo   /   2.8.1", 54, 984, 1290, 1494))
  }

  @Test fun recoveryReceiptIncludesTheBacklogDetailsAndByline() {
    checkDetail("在 X 上查 Keplin 最新的文件同步状态公告", "Keplin", "@KeplinLab",
      "Keplin sync status · 文件同步服务已经恢复。\n\n" +
        "积压任务将在两小时内自动补齐，无需重新上传。共享链接一直可以正常访问。",
      468, 893, "01:28", 2047)
  }
}
