package app.kivio.agent

import java.text.Normalizer

/** Compare names against the caller's permitted launchers only. Category
 * translations qualify a brand, never supply one. Keep this separate from
 * the more permissive suggestions for files and contacts. */
internal object AppNames {
  private val categories=listOf(
    "weather|天气|天氣", "calendar|日历|日曆", "maps|map|地图|地圖", "navigation|导航|導航",
    "browser|浏览器|瀏覽器", "search|搜索", "mail|email|邮箱|邮件|郵箱", "notes|笔记|筆記|便签",
    "music|音乐|音樂", "video|视频|視頻", "news|新闻|新聞", "camera|相机|相機", "photos|相册|相簿",
    "shopping|商城|购物|購物", "delivery|外卖|外賣", "travel|旅行", "reader|阅读|閱讀",
    "drive|网盘|云盘", "files|文件", "calculator|计算器|計算器", "clock|时钟|時鐘",
    "dictionary|词典|字典", "translate|translator|翻译|翻譯", "sports|运动|運動", "health|健康"
  ).flatMap{group->group.split('|').map{it to group.substringBefore('|')}}.sortedByDescending{it.first.length}
  private val edition=Regex("""(?:极速版|专业版|国际版|轻量版|标准版|企业版|体验版|测试版|lite|pro|plus|beta|hd|\d+)$""")
  private val separators=Regex("""[\p{Zs}_-]+""")
  private val letters=Regex("[a-z]{4,32}")
  private val chinese=Regex("""\p{IsHan}{2,12}""")
  private val plain=Regex("""[a-zA-Z\p{IsHan} ]+""")
  private val packageName=Regex("""[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+""")
  private val generic=setOf("android","mobile","apps","free","best","system","local","today","daily","live","global")
  private val compound=Regex("""(?<![a-z0-9_.@#-])([a-z]{4,32})[ \u3000]+("""+
    categories.joinToString("|"){it.first}+""")(?![a-z0-9_-])""",RegexOption.IGNORE_CASE)

  /** A launcher can omit the publisher or translate the product category.
   * A package fragment alone is never sufficient to establish an alias. */
  fun qualified(app:TargetApp,name:String):Boolean{
    val hit=compound.matchEntire(name)?:return false
    val brand=hit.groupValues[1].lowercase()
    if(brand in generic || app.packageId.split('.').getOrNull(1)!=brand)return false
    val category=parse(name)?.category?:return false
    if(!TaskRouter.knownHandler(category,app))return false
    val title=parse(app.title)?:return false
    return title.category==category && title.edition.isEmpty() &&
      (title.brand.isEmpty() || title.brand==brand)
  }

  // An installed one-word title can also be the publisher part of a
  // longer name. A second launcher overlapping the remaining word makes
  // the short title ambiguous, not permission to open either package.
  private val paired=Regex("""(?<![a-zA-Z0-9_.@#-])([A-Z][a-zA-Z0-9]{2,30}) +([A-Z][a-zA-Z0-9]{2,30})(?![a-zA-Z0-9_-])""")
  private fun overlap(hit:MatchResult,apps:List<TargetApp>):List<TargetApp>{
    if(compound.matches(hit.value) || apps.none{it.title.equals(hit.groupValues[1],true)})return emptyList()
    val prefix=hit.groupValues[2]+" "
    return apps.filter{it.title.startsWith(prefix,true)}
  }

  fun compounds(prompt:String,apps:List<TargetApp>):List<String>{
    val text=AgentContext.appText(prompt)
    val pairedTitles=paired.findAll(text).filter{overlap(it,apps).isNotEmpty()}
    val qualifiedTitles=compound.findAll(text).filter{hit->
      val prefix=hit.groupValues[1]
      // A full launcher name takes precedence. Otherwise a category can
      // itself be the requested operation, with its object following it.
      // Do not veto an exact launcher match on that inferred name alone.
      if(apps.any{it.title.equals(hit.value,true) || qualified(it,hit.value)})return@filter true
      val operation=parse(hit.groupValues[2])?.category=="search" &&
        text.substring(hit.range.last+1).trimStart().firstOrNull()?.isLetterOrDigit()==true
      !operation && apps.any{it.title.equals(prefix,true)}
    }
    return (qualifiedTitles+pairedTitles).map{it.value}.distinctBy{it.lowercase()}.take(2).toList()
  }

  fun abbreviated(full:String,wanted:String):Boolean{
    if(full.equals(wanted,true))return false
    val category=parse(full)?.category
    return AgentContext.namedApp(full,wanted) || category!=null &&
      categories.any{it.second==category && it.first.equals(wanted,true)}
  }
  // Existing publisher and edition evidence vetoes a proposed capability.
  // Never use these fragments to infer a capability from the user's text.
  fun conflicts(name:String,labels:List<String>):Boolean{
    val parsed=parse(name)?:return true
    if(parsed.edition.isNotEmpty())return true
    val category=parsed.category?:return false
    return labels.none{parse(it)?.category==category} ||
      parsed.brand !in generic && letters.matches(parsed.brand)
  }
  private data class Name(val full:String,val brand:String,val category:String?,val edition:String)
  private fun parse(raw:String):Name?{
    if(raw.length !in 2..48 || !LookupTarget.accepts(raw) || packageName.matches(raw) ||
        raw.any{it in "/\\:@<>;"})return null
    val full=Normalizer.normalize(raw,Normalizer.Form.NFKC).lowercase().replace(separators,"")
    val suffix=edition.find(full)?.value.orEmpty()
    val base=full.removeSuffix(suffix)
    val category=categories.firstOrNull{base.endsWith(it.first)}
    return Name(full,if(category==null)base else base.removeSuffix(category.first),category?.second,suffix)
  }
  private fun spelling(word:String,romanize:(String)->String):String{
    if(letters.matches(word))return word
    if(!chinese.matches(word))return ""
    return romanize(word).lowercase().replace(" ","").takeIf(letters::matches).orEmpty()
  }

  /** This checks one candidate, not uniqueness. The caller must still
   * reject ambiguous matches, require the user's words and rebind locally. */
  fun corroborated(name:String,app:TargetApp,romanize:(String)->String):Boolean{
    if(!plain.matches(name) || !plain.matches(app.title) || !packageName.matches(app.packageId))return false
    val wanted=parse(name)?:return false
    val actual=parse(app.title)?:return false
    if(wanted.category==null || wanted.category!=actual.category ||
        wanted.edition.isNotEmpty() || actual.edition.isNotEmpty())return false
    // A homophone written with different Chinese characters is not a translation.
    if(wanted.brand!=actual.brand && chinese.matches(wanted.brand) && chinese.matches(actual.brand))return false
    val key=spelling(wanted.brand,romanize)
    if(key.isEmpty() || key in generic || categories.any{it.first==key} || key!=spelling(actual.brand,romanize))return false
    return app.packageId.split('.').drop(1).any{it.equals(key,true)}
  }

  /** Suggestions preserve alternative editions and duplicate labels across
   * packages. No fuzzy match, prefix or shortened version authorizes a launch. */
  fun candidates(name:String,apps:List<TargetApp>,romanize:(String)->String):List<TargetApp>{
    val wanted=parse(name)?:return emptyList()
    val overlaps=paired.findAll(name).flatMap{overlap(it,apps)}.distinct().toList()
    val cache=mutableMapOf<String,String>()
    fun sound(s:String)=cache.getOrPut(s){spelling(s,romanize)}
    fun same(a:String,b:String)=a==b || sound(a).let{it.isNotEmpty() && it==sound(b)}
    fun rank(app:TargetApp):Int?{
      val actual=parse(app.title)?:return null
      if(name.equals(app.title,true))return 0
      if(actual.full==wanted.full)return 1
      if(app in overlaps)return 4
      if(wanted.brand.isBlank())return null
      if(wanted.category!=null){
        if(wanted.category!=actual.category || !same(wanted.brand,actual.brand))return null
        return if(wanted.edition==actual.edition)2 else 3
      }
      if(same(wanted.full,actual.full))return 2
      if(wanted.edition.isNotEmpty())return null
      if(same(wanted.full,actual.brand))return 3
      if(chinese.matches(wanted.full) || letters.matches(wanted.full)){
        if(actual.full.startsWith(wanted.full))return 4
        if(letters.matches(wanted.full) && chinese.matches(actual.brand) &&
            sound(actual.brand).startsWith(wanted.full))return 5
      }
      return null
    }
    return apps.mapNotNull{app->rank(app)?.let{it to app}}.sortedBy{it.first}
      .map{it.second}.distinctBy{it.packageId}.take(5)
  }
}
