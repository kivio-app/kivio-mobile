package app.kivio.agent

/** A single foreground or isolated display task owns this attempt. Neither
 * model text, a search result nor a successful ACTION_CLICK is a receipt. */
internal class MediaPlayback(private val app:TargetApp,val subject:DeviceSubject) {
  private val name get()=subject.name
  private var searchKey=subject.name
  fun searched(binding:SearchSubject){
    if(!attempted && binding.forSubject(subject,app.packageId))binding.alternate()?.let{searchKey=it}
  }
  private var sent:List<String>?=null
  private var sentAt=0L
  private var silentBefore=false
  private var audioStarted=false
  private var resumed=false
  val attempted get()=sent!=null
  fun expired(now:Long)=attempted && now-sentAt !in 0L..4000L

  private fun safe(page:ObservedPage)=subject.playback && page.app==app.packageId && page.window>=0 &&
    !page.blocked && !page.hasDraft && !page.hasEditor && !page.idleReply &&
    !ScreenPrivacy.shouldHideImage(page) && page.text.none(ScreenPrivacy.sensitiveCaption::containsMatchIn) &&
    name.length in 2..100 && name.any(Char::isLetter) && NavigationGoal.safe(name)

  // Match one complete title or artist field in the accessible name of
  // the actual button. Never join unrelated siblings, headings or OCR.
  private fun item(page:ObservedPage,node:Control,pause:Boolean):List<String>? {
    if(node.kind!="tap" || node.selected || node.role !in buttons || node.fileZone.isNotEmpty() ||
       node.key.isNotEmpty() && !buttonKey.matches(node.key) || node.label.length !in 3..129 ||
       !safeLabel(node.label) || node.label !in page.text)return null
    val prefix=(if(pause)pausing else playing).find(node.label)?:return null
    val anchor=page.positions.singleOrNull{it.text==node.label && !it.paired &&
      "${it.left} ${it.top} ${it.right} ${it.bottom}"==node.bounds && it.right>it.left && it.bottom>it.top}?:return null
    // Ads and purchase badges may be siblings of an innocuous play button.
    if(page.positions.any{it.top<anchor.bottom && it.bottom>anchor.top && !safeLabel(it.text)})return null
    val rest=node.label.drop(prefix.value.length).trim()
    if(anotherAction.containsMatchIn(rest))return null
    val fields=rest.split(separator).map{it.trim().removeSurrounding("《","》").lowercase()}
    if(fields.size !in 1..2 || fields.any(String::isBlank))return null
    // An untyped pause label can already describe a playing item in
    // artist–title order. Do not offer another tap in that situation.
    val expected=if(subject.titleOnly)fields.first() else fields.last()
    if(!expected.equals(name,true) && !(pause && !subject.titleOnly && fields.first().equals(name,true) &&
        !rest.contains(" by ",ignoreCase=true)))return null
    if(subject.creator?.let{fields.size!=2 || !fields.last().equals(it,true)}==true)return null
    return fields
  }

  fun confirmed(page:ObservedPage,now:Long):Boolean {
    if(!safe(page) || expired(now) || attempted && now<=sentAt)return false
    val current=page.nodes.mapNotNull{item(page,it,true) ?:
      if(audioStarted || resumed)trackRow(page,it,receipt=true) else null}.singleOrNull()?:return false
    return sent==null || sent==current
  }

  // An alternative to a self-contained Play button is a typed track result
  // already visible in this app. Its title and artist must be passive descendants of
  // ONE clickable list item. No OCR, neighbouring controls or page headings.
  fun track(page:ObservedPage,node:Control)=trackRow(page,node,receipt=false)

  // Selected is also true when paused. Only a distinct passive status in
  // this very row can corroborate the audio transition after our dispatch.
  private fun trackRow(page:ObservedPage,node:Control,receipt:Boolean):List<String>? {
    // A user may request any work by an artist. An already visible,
    // fully attributed track does not need a preceding search action.
    val onScreen=page.lookupEcho==null && !subject.titleOnly && subject.creator==null
    if(!safe(page) || !onScreen && page.lookupEcho!=searchKey || node.kind!="tap" || !node.inCollection ||
       receipt && !node.selected || node.role !in containers || !rowKey.matches(node.key) ||
       node.fileZone.isNotEmpty() || !safeLabel(node.label))return null
    val words=node.label.split(" · ")
    // Selection is not transport state. A selected row can be resumed only
    // with an explicit, unique paused marker on that very item.
    val markers=words.filter{it.lowercase() in playingStatus || it.lowercase() in pausedStatus}
    if(node.selected){
      val status=markers.singleOrNull()?.lowercase()?:return null
      if(status !in (if(receipt)playingStatus else pausedStatus))return null
    }else if(markers.isNotEmpty())return null
    val labels=words-markers.toSet()
    if(labels.size !in 2..3)return null
    val title=labels.first()
    val byline=labels.last()
    val artist=trackBy.matchEntire(byline)?.groupValues?.get(1)?:return null
    val matches=(if(subject.titleOnly)title else artist).equals(name,true)
    if(title.isBlank() || !matches || subject.creator?.equals(artist,true)==false ||
       labels.any(anotherAction::containsMatchIn) || title !in page.text || byline !in page.text)return null
    val box=node.bounds.split(" ").mapNotNull(String::toIntOrNull)
    if(box.size!=4)return null
    val (left,top,right,bottom)=box
    val inside=page.positions.filter{it.left>=left && it.right<=right && it.top>=top && it.bottom<=bottom}
    if(node.selected){
      val marker=markers.single()
      if(inside.count{it.text.lowercase() in playingStatus || it.text.lowercase() in pausedStatus}!=1)return null
      if(marker !in page.text || inside.singleOrNull{it.text==marker && !it.paired &&
          it.right>it.left && it.bottom>it.top}==null)return null
    }
    val first=inside.singleOrNull{it.text==title && !it.paired}?:return null
    val second=inside.singleOrNull{it.text==byline && !it.paired}?:return null
    if(first.bottom>second.top || inside.any{excluded.containsMatchIn(it.text)})return null
    return listOf(title.lowercase(),artist.lowercase())
  }

  private fun options(page:ObservedPage):Map<Control,List<String>> {
    if(attempted || !safe(page) || page.nodes.any{item(page,it,true)!=null})return emptyMap()
    val choices=page.nodes.mapNotNull{node->(item(page,node,false)?:track(page,node))?.let{node to it}}
    // A request for one particular work must not silently pick another
    // recording when the page contains several identically named results.
    if(subject.titleOnly && choices.map{it.second}.distinct().size>1)return emptyMap()
    return choices.filter{(_,title)->choices.count{it.second==title}==1}.toMap()
  }
  fun single(page:ObservedPage)=options(page).keys.singleOrNull()?.let{Decision("tap",it.id)}
  fun offered(page:ObservedPage)=options(page).keys
  fun allows(page:ObservedPage,d:Decision)=d.type=="tap" && options(page).keys.any{it.id==d.id}

  /** Call only after the live display, grant and refreshed node checks.
   * Spend before crossing into Android, including when the reply is lost. */
  fun dispatch(before:ObservedPage,now:ObservedPage,node:Control,at:Long,wasSilent:Boolean=false,click:()->Boolean):PageDispatch {
    if(before.window!=now.window || before.app!=now.app || before.selectedTabs!=now.selectedTabs ||
       before.viewport!=now.viewport || before.lookupEcho!=now.lookupEcho || node !in options(before))return PageDispatch.BLOCKED
    sent=options(now)[node]?:return PageDispatch.BLOCKED
    sentAt=at
    // A verified paused -> playing transition on the same attributed row
    // is evidence even when audio is routed off this device.
    resumed=node.selected
    silentBefore=wasSilent
    return PageDispatch.request(click)
  }

  // Android's global audio signal cannot identify the artist. Never turn it
  // into a positive receipt; describe what was observed without a second tap.
  fun observeAudio(active:Boolean){
    if(attempted && silentBefore && active)audioStarted=true
  }

  fun result(english:Boolean):String{
    // Only include a creator checked by the same button or attributed row.
    val by=subject.creator?.takeIf{sent?.lastOrNull().equals(it,true)}
    val item=if(by==null)name else "$name — $by"
    return if(english)app.title+" shows playback of “$item”." else app.title+" 显示正在播放「$item」。"
  }
  fun missing(english:Boolean)=when {
    audioStarted->if(english)"Selected “$name”. Audio started, but I couldn't verify the current track."
      else "已点选「$name」的播放项，检测到音频开始播放，尚未核实当前曲目。"
    attempted->if(english)"Playback of “$name” was not verified. I didn't press play again."
      else "还没核实「$name」正在播放，未重复点击。"
    else->if(english)"I couldn't verify a play control for “$name”. Playback is unconfirmed."
      else "还没找到能核对「$name」的播放入口，未确认播放。"
  }
  companion object {
    const val HINT="搜索命中不能证明已播放。请继续检查目标的播放入口或换一个可用的搜索、翻页路径。"
    private val buttons=setOf("Button","ImageButton")
    private val pausedStatus=setOf("已暂停","暂停中","paused")
    private val playingStatus=setOf("正在播放","now playing","playing")
    private val containers=setOf("View","ViewGroup","LinearLayout","RelativeLayout","FrameLayout")
    private val rowKey=Regex("""(?:(?:track|song|media|result)_?)?(?:row|item)(?:_?(?:root|container))?""",RegexOption.IGNORE_CASE)
    private val trackBy=Regex("""(?:歌曲|单曲|song|track)\s*[•·∙‧-]\s*(.+)""",RegexOption.IGNORE_CASE)
    private val buttonKey=Regex("""(?:(?:media|player|audio|video|music|action|control|btn|button)_?)*(?:play(?:_?pause)?|pause(?:_?play)?)(?:_?(?:button|btn|control|icon))?""",RegexOption.IGNORE_CASE)
    private val playing=Regex("""^(?:播放\s*|play\b\s*)[：:,，·]?\s*""",RegexOption.IGNORE_CASE)
    private val pausing=Regex("""^(?:暂停\s*|pause\b\s*)[：:,，·]?\s*""",RegexOption.IGNORE_CASE)
    private val separator=Regex("""\s+(?:-|–|—|by)\s+|[·,，]""",RegexOption.IGNORE_CASE)
    private val anotherAction=Regex("""播放|暂停|下一首|上一首|停止|\b(?:play|pause|resume|skip|next|previous|stop)\b""",RegexOption.IGNORE_CASE)
    private val excluded=Regex("""广告|推广|赞助|会员|付费|购买|开通|优惠|试听|试用|全部|歌单|列表|随机|收藏|下载|加购|付钱|续费|注册|权限|私密|关注|分享|直播|[¥$￥]|sponsor|promot|advert|premium|trial|playlist|shuffle|download|follow|signin|signup|register|payment|\b(?:ad|ads|vip|all|like|join|free|live|queue|buy|login|subscription)\b""",RegexOption.IGNORE_CASE)
    private fun safeLabel(text:String)=NavigationGoal.safe(text) && !excluded.containsMatchIn(text)
    fun transport(node:Control)=node.kind=="tap" && (playing.containsMatchIn(node.label) ||
      pausing.containsMatchIn(node.label) || buttonKey.matches(node.key))
    // A playable result can start audio without a separate Play button.
    fun playableRow(node:Control)=node.kind=="tap" && node.inCollection &&
      node.label.split(" · ").any(trackBy::matches)
  }
}
