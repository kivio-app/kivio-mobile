package app.kivio.agent

/** One bounded correction before dispatch. No value, model output, exception
 * text or previous provider's details cross this boundary. */
internal enum class PlanRepair(private val reason:String) {
  FALLBACK(""),
  INPUT("先看用户已给的材料能否直接完成请求。能直接回答就用 chat，只在确实缺少必要信息时才提问"),
  REPLY("先核对原问题、你的追问和用户补充。若已给出区分线索，不再泛泛追问。公开对象身份或资料不确定用 search，已知则 chat。单步 chat、ask、search 的顶层 replyTo 用原问倒数序号，取消或新问题用 0"),
  RESUME("上轮查证仍有缺口。复核本句是否只是在纠正途径或补充条件。若要求继续查证，保留主题并用对应工具查阅，不能以只开首页、重复询问已知条件或直接表示做不到代替。若是停止、讨论、另做创作或换题，尊重最新要求"),
  SUBJECT("先用近期问答核对指代。上轮资料有缺项仍可辨认对象，确有歧义才问。本轮点名应用查找或播放时，用单步 phone，value=inspect，target 照录本轮应用，objective 写完整目标，省略 lookup 和 coverage。subject 只摘取已知的公开名称，playback 明确是否要求现在播放，取消则不执行"),
  REFERENCE("复核本句是在纠正上轮交付物的对象还是另起任务。仅补充对象不能打开或操作应用，按用户原意更新方案。任何图片新提议都要重新确认，取消或询问状态不得重发"),
  EMPTY("没有收到内容"),
  FORMAT("结构错误，单步用 tool，多步用 steps 数组，勿同时返回"),
  TOOL("勿自造工具。应用内查阅用 tool=phone，target=应用原名，value=inspect，objective=查阅目标"),
  TARGET("缺少 target，填写功能 ID 或用户指明的应用，无法确定就 ask"),
  PAGE("打开应用首页用 open，不填 value。去指定页面用 phone 和对应 value，查内容用 inspect 并列明核实目标"),
  SURFACE("surface 只适用于应用和消息，值为 visible 或 background，未指定就省略"),
  LOOKUP("search 不带 lookup、locate、coverage。phone 查阅用 inspect。精确 lookup 与 coverage 互斥"),
  MESSAGE("objective 只摘用户给的收件人，value 用原文或按用户表达目的拟一条可核对的短消息并标 composed=true，不得代确认或改变渠道"),
  COMPUTER("核对电脑的 entity、delivery 和 machine，其他工具不能带这些字段"),
  TIME("timer 用 duration_seconds 正整数秒，alarm 用 HH:mm，objective 摘原时间，只追问缺项"),
  IMAGE("仅在可生图且用户要求时单独提议 {\"tool\":\"generate_image\",\"objective\":\"完整绘图要求\"}，勿加模型或授权"),
  VALUE("核对本步 value 是否缺失或类型不符，缺必要信息用 ask"),
  SOURCE("search 只用支持的公开来源和简短检索词，不传账号、网址或私密信息。指定应用内查找用 phone 和 inspect，保留平台名"),
  WEB_FORMAT("只返回当前网页工具的一个 JSON 对象，不附加说明或其他指令"),
  WEB_QUERY("查阅参数不可用。保持原查阅目标和站点，search_web 的 site 只写域名，query 用简短公开关键词，不含网址、域名、路径或搜索语法"),
  SOURCES("查证来源不全。steps 并列所需来源，网页用独立 search，应用用 phone inspect 写明目标。打开应用或站内链接不能替代查证"),
  SEQUENCE("核对步骤顺序并去重，独立工具不可混排，未核实条件只规划查证");

  val instruction get()=if(reason.isEmpty())"" else "\n上次计划未通过校验，尚未执行。$reason。按原目标和限制重拟，只输出 JSON。"

  class Invalid(val issue:PlanRepair,val detail:DeviceSubject.Issue?=null):IllegalArgumentException(issue.name)
  fun ensure(valid:Boolean) { if(!valid)throw Invalid(this) }
  inline fun <T> checked(block:()->T):T = try { block() }
    catch(e:Invalid){throw e}
    catch(_:IllegalArgumentException){throw Invalid(this)}
    catch(_:org.json.JSONException){throw Invalid(this)}
}
