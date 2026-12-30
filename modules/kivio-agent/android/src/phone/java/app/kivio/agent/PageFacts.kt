package app.kivio.agent

/** Derive display state from independent visible controls. This never interprets
 * the user's task or chooses a button. A single action label is not a receipt. */
internal object PageFacts {
  // A child clipped to the top of a scrolling viewport can be any row.
  // Reserve the legacy top-bar hint for fixed content. An explicit heading
  // keeps its semantics when a section is inside the moving container.
  fun isHeading(action:Boolean,declared:Boolean,key:String,role:String,top:Int,moving:Boolean)=
    !action && (declared || key=="breadcrumb_text" || key=="header_title" ||
      !moving && role=="TextView" && top<164)

  /** One read-only observation, never an action target or an inferred
   * conclusion. Keep original labels and repeated values in screen order. */
  data class Observation(val values:List<String>,val selected:List<String>,val actions:List<String>)

  class Frame {
    private val values=mutableListOf<String>()
    private val selected=linkedSetOf<String>()
    private val actions=linkedSetOf<String>()
    private var incomplete=false

    // Exclude collection rows so independent items cannot be joined into
    // one control panel. Never infer semantics from a resource id or locale.
    fun see(labels:List<String>,chosen:Boolean,action:Boolean) {
      if(incomplete || labels.isEmpty())return
      val group=when{chosen->selected;action->actions;else->values}
      for(label in labels.distinct()){
        if(label.isBlank())continue
        if(label.length>80 || label.any(Char::isISOControl) || ScreenPrivacy.scrub(label)!=label ||
           ScreenPrivacy.sensitiveCaption.containsMatchIn(label) || "[号码已隐藏]" in label){
          incomplete=true
          return
        }
        group.add(label)
      }
      if(values.size>12 || selected.size>4 || actions.size>12)incomplete=true
    }
    fun snapshot():Observation? {
      if(incomplete || selected.isEmpty() && actions.isEmpty())return null
      val passive=values.filterNot{it in selected || it in actions}
      return Observation(passive,selected.toList(),actions.toList())
    }
  }

  fun observation(page:ObservedPage):Observation?{
    val frame=page.observation?:return null
    if(page.blocked || page.hasDraft || page.hasEditor || page.nodes.any{it.kind=="search"} ||
       ScreenPrivacy.shouldHideImage(page) || page.text.any(ScreenPrivacy.sensitiveCaption::containsMatchIn))return null
    return frame.takeIf{it.values.isNotEmpty() && (it.actions.isNotEmpty() || it.selected.isNotEmpty()) &&
      (it.values+it.selected+it.actions).all{label->label in page.text && ScreenPrivacy.scrub(label)==label}}
  }

  private val clocks=setOf("com.android.deskclock","com.google.android.deskclock")
  val clockTabs=setOf("计时器","秒表","时钟","闹钟")
  fun isClock(app:String)=app in clocks
  private val pause=listOf("Pause","暂停")
  private val lap=listOf("Lap","计次","计圈","分段")
  private val start=listOf("Start","Resume","开始","继续")
  private val reset=listOf("Reset","重置","复位")

  // Track visible indicators independently of the subset of actions allowed for
  // navigation. For example Reset is useful evidence but must never be tappable.
  class Clock @JvmOverloads constructor(app:String,labels:()->Map<String,String> = {emptyMap()}) {
    private val active=app in clocks
    private val localized by lazy(labels)
    private val names=mutableMapOf<String,Set<String>>()
    private val selected=linkedSetOf<String>()
    val selectedTabs get()=selected.toSet()
    fun tabBar(key:String,role:String)=active && key=="tabs" &&
      role in setOf("HorizontalScrollView","TabLayout","LinearLayout","TabWidget")
    // DeskClock makes the selected tab non-clickable. Capture this fact
    // independently of the node list from which actions may be chosen.
    fun tab(key:String,labels:List<String>,chosen:Boolean,inside:Boolean)=
      tabTitle(key,labels,chosen,inside)!=null
    fun tabTitle(key:String,labels:List<String>,chosen:Boolean,inside:Boolean):String? {
      if(!active || labels.isEmpty() || labels.any{it.isBlank()})return null
      val keyed=clockMenus[key.removePrefix("tab_")].takeIf{key.startsWith("tab_menu_")}
      if(!inside && keyed==null)return null
      // Translations can collide across two tabs. A known tab ID can
      // disambiguate matching text, but cannot override a contradictory label.
      val candidates=if(keyed==null)clockTabs else setOf(keyed)
      val name=candidates.singleOrNull{title->
        labels.all{label->NavigationGoal.names(title).any{it.equals(label,true)} ||
          localized[title]?.equals(label,true)==true}
      }?:return null
      if(chosen)selected.add(name)
      return name
    }
    fun see(key:String,labels:List<String>,selected:Boolean=false){
      if(!active)return
      if(key=="tab_menu_stopwatch" && selected)names[key]=emptySet()
      if(key=="stopwatch_time_wrapper")names[key]=emptySet()
      if(labels.isEmpty())return
      when(key){
        "stopwatch_time_text","stopwatch_hundredths_text","fab","left_button","right_button" -> names[key]=labels.toSet()
      }
    }
    fun observed():Map<String,Set<String>> = names.toMap()
  }

  // DeskClock owns these translations. Only a known package, an actual tab
  // container (or exact tab ID) and an unambiguous label can match.
  val clockMenus=mapOf("menu_alarm" to "闹钟","menu_clock" to "时钟",
    "menu_timer" to "计时器","menu_stopwatch" to "秒表")

  /** A clickable detail card can own several passive fields. Editors,
   * buttons and list rows break the scope, including their descendants. */
  class Detail private constructor(private val fields:Rows.Item?,private val excluded:Boolean){
    constructor():this(null,false)
    fun child(role:String,clickable:Boolean,skip:Boolean):Detail=when{
      excluded->this
      skip || role=="Button" || role=="ImageButton" || role=="SearchView" || role=="SearchBar" ||
        role=="EditText" || role=="SearchAutoComplete"->Detail(null,true)
      clickable->Detail(Rows.Item(),false)
      else->this
    }
    fun observe(role:String,labels:List<String>,control:Boolean,heading:Boolean,passive:Boolean):List<String>{
      if(excluded || control)return emptyList()
      fields?.add(role,labels,false)
      return if(heading || passive)labels else emptyList()
    }
    fun labels()=fields?.values().orEmpty()
  }

  /** A clickable list item can still contain returned data. Keep the visible
   * body, never the button or tab used to open that list. No new action IDs. */
  class Rows(private val app:String) {
    private val documents=app=="com.android.documentsui" || app=="com.google.android.documentsui"
    private val observed=linkedSetOf<String>()
    private val groups=mutableListOf<List<String>>()
    // Compose lazy collections often expose neither IDs nor item metadata.
    // Accumulate each direct child's passive text separately. A navigation
    // label alone or two independent buttons cannot become a result.
    class Item {
      private val words=linkedSetOf<String>()
      private var text=false
      fun add(role:String,labels:List<String>,control:Boolean) {
        if(control || words.size>=8 || role!="TextView" && role!="View")return
        val value=labels.firstOrNull()?.takeIf{it.isNotBlank()}?:return
        if(role=="TextView" && value.any(Char::isLetter))text=true
        words.add(value)
      }
      fun values():List<String> = if(text && words.size>=2)words.toList() else emptyList()
    }
    fun finish(part:Item){
      val words=part.values()
      if(words.isNotEmpty() && groups.size<16){
        groups.add(words)
      }
    }
    fun grouped(text:Collection<String>)=groups.map{row->row.filter{text.contains(it)}}.filter{it.size>1}
    fun item(key:String,role:String,inList:Boolean,collectionItem:Boolean)=
      if(documents) key=="item_root"
      else inList && collectionItem && role !in setOf("Button","Tab","CheckBox","Switch")

    fun see(key:String,role:String,labels:List<String>,inRow:Boolean,control:Boolean){
      if(control || !inRow || role!="TextView" || observed.size>=32)return
      if(if(documents)key !in setOf("title","details","date")
        else key !in setOf("title","headline","description","subtitle","item_title","story_title","text1","text2"))return
      labels.firstOrNull()?.takeIf{it.isNotBlank()}?.let{observed.add(it)}
    }

    fun visible(text:Collection<String>):Set<String> = observed.intersect(text.toSet())+grouped(text).flatten()
  }

  fun records(page:ObservedPage):List<String> {
    if(page.blocked)return emptyList()
    val rows=page.rows.filter{row->row.all{it in page.entries && it in page.text}}
    val singles=page.entries-rows.flatten().toSet()
    return (rows.map{it.joinToString(" · ").take(360)}+singles.filter{it in page.text}).take(32)
  }

  // DeskClock makes both counter TextViews invisible while blinking a
  // paused reading. Re-observe a visible frame. Never read hidden fields,
  // reissue a model request, tap again or reuse a value from another frame.
  fun waitForValue(page:ObservedPage,attempt:Int)=attempt in 0 until 5 && !page.blocked &&
    page.app in clocks && "stopwatch_time_wrapper" in page.indicators &&
    ("stopwatch_time_text" !in page.indicators ||
     "stopwatch_hundredths_text" !in page.indicators && "left_button" !in page.indicators &&
     "right_button" !in page.indicators && page.indicators["fab"].orEmpty().any{it in start})

  private val wholeSeconds=Regex("""(?:\d{1,4}[:：]){0,2}\d{1,2}""")
  private val hundredths=Regex("""\d{2}""")
  // A static reading, never an inference that the partly covered play
  // button is in a particular state. Do not combine separately sampled digits.
  fun dialSnapshot(app:String,fields:Map<String,Set<String>>):String? {
    if(!isClock(app) || fields.size!=3 || "tab_menu_stopwatch" !in fields ||
      "stopwatch_time_wrapper" !in fields)return null
    val value=fields["stopwatch_time_text"]?.singleOrNull()?.takeIf(wholeSeconds::matches)?:return null
    return "秒表读数 $value（整秒快照）"
  }
  fun state(page:ObservedPage):List<String> {
    if(page.selectedTabs.isNotEmpty() && page.selectedTabs!=setOf("秒表"))return emptyList()
    val indicators=page.indicators
    if(page.blocked || page.app !in clocks || indicators["stopwatch_time_text"].isNullOrEmpty())return emptyList()
    fun button(key:String,names:List<String>)=indicators[key].orEmpty().any{label->
      names.any{it.equals(label,true)}
    }
    // The timer shares the floating button. Require the actual stopwatch
    // counter and its distinct second control on the same display.
    val running=button("fab",pause) && button("right_button",lap)
    val stopped=button("fab",start) && button("left_button",reset)
    // Some Clock versions expose only whole seconds to an accessibility
    // service. Report exactly that precision without inferring hidden digits.
    val dial="stopwatch_time_wrapper" in indicators
    val selected="tab_menu_stopwatch" in indicators
    val base=indicators["stopwatch_time_text"]?.singleOrNull(wholeSeconds::matches)
    val fraction=indicators["stopwatch_hundredths_text"]?.singleOrNull(hundredths::matches)
    if(!running && !stopped && dial && (selected || page.contains("秒表")) &&
       button("fab",listOf("Start","开始")) && "left_button" !in indicators && "right_button" !in indicators &&
       base in setOf("00","0","00:00","0:00")){
      if(fraction=="00")return listOf("秒表读数 0.00")
      if(selected && "stopwatch_hundredths_text" !in indicators)return listOf("秒表读数 $base（整秒）")
    }
    return when {
      running && !stopped -> listOf("秒表正在运行")
      stopped && !running -> {
        // Some clocks expose SS and the two decimal places in sibling views.
        // Only bind the pair to a stationary reading. Live counters change
        // between model requests, so they can prove motion but not a final time.
        if(base!=null && fraction!=null)listOf("秒表已暂停","秒表读数 $base.$fraction")
        else if(base!=null && selected && dial && "stopwatch_hundredths_text" !in indicators)
          listOf("秒表已暂停","秒表读数 $base（整秒）")
        else listOf("秒表已暂停")
      }
      else -> emptyList()
    }
  }

  fun text(page:ObservedPage):String {
    if(page.blocked)return ""
    return (state(page)+records(page)+page.text).distinct().joinToString("\n").take(1000)
  }
}
