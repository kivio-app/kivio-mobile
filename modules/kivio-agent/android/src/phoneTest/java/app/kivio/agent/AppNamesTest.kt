package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class AppNamesTest {
  private val weather=TargetApp("com.moji.mjweather","墨迹天气")
  private val lite=TargetApp("com.moji.lite","墨迹天气极速版")
  private val calendar=TargetApp("com.moji.calendar","墨迹日历")
  private val other=TargetApp("com.qingkong.forecast","晴空天气")
  private val note=TargetApp("org.feixing.notes","飞行笔记")
  private fun romanize(word:String)=when(word){
    "墨迹","墨记"->"moji"
    "墨迹天气"->"mojitianqi"
    "晴空"->"qingkong"
    "飞行"->"feixing"
    "飞行笔记"->"feixingbiji"
    "美团"->"meituan"
    else->""
  }
  private fun candidates(name:String,vararg apps:TargetApp)=AppNames.candidates(name,apps.toList(),::romanize)
  private fun verified(name:String,app:TargetApp=weather)=AppNames.corroborated(name,app,::romanize)

  @Test fun overlappingLauncherWordsAreOnlyProposalsUntilAFullNameIsChosen(){
    val company=TargetApp("org.example.home","North")
    val reader=TargetApp("org.example.reader","Wind Reader")
    val apps=listOf(company,reader)
    val request="在 North Wind 查看今天的文章"
    assertNull(TaskRouter.bind("North",apps,request))
    assertEquals(listOf(reader),candidates("North Wind",company,reader))
    assertEquals(reader,TaskRouter.bind(reader.title,apps,guidedPrompt(request,reader.title)))
    assertEquals(company,TaskRouter.bind("North",apps,"打开 North"))
    assertEquals(company,TaskRouter.bind("North",apps,"在 North 查看 Wind Reader"))
  }

  @Test fun completeBrandCategoryAndPackageSegmentAgreeAcrossLanguages(){
    for(name in listOf("Moji Weather","MOJI天气","MojiWeather","Mo Ji Weather")){
      assertEquals(name,listOf(weather),candidates(name,other,calendar,weather,note))
      assertTrue(name,verified(name))
    }
    assertTrue(verified("墨迹天气",weather.copy(title="Moji Weather")))
    assertTrue(verified("Moji Weather",weather.copy(title="MOJI天气")))
    assertTrue(verified("Feixing Notes",note))
    assertEquals(listOf(note),candidates("Feixing Notes",weather,other,note))
    assertEquals(listOf(weather),candidates("moji tianqi",calendar,weather))
  }

  @Test fun matchingAnEditionOrPrefixIsOnlyASuggestion(){
    val en=TargetApp("net.moji.forecast","Moji Weather")
    assertEquals(listOf(en,weather,lite),candidates("Moji Weather",other,lite,calendar,weather,en))
    assertEquals(listOf(weather,lite),candidates("墨迹天气",lite,weather,other))
    assertEquals(listOf(lite,weather),candidates("墨迹天气极速版",weather,lite))
    assertEquals(setOf(weather,lite,calendar),candidates("Moji",weather,other,calendar,lite).toSet())
    assertEquals(listOf(note),candidates("飞行",note,weather))
    assertFalse(verified("Moji",weather))
    assertFalse(verified("Moji Weather",lite))
    assertFalse(verified("Moji Weather Pro",weather))
    assertFalse(verified("Moji Weather",calendar))
  }

  @Test fun categoryAloneAndUnrelatedBrandsDoNotSelectAnApplication(){
    for(name in listOf("Weather","天气","Another Weather","Mo Weather","Moji Music","Moji Maps",
        "com.moji.mjweather","http://moji.test/","Moji\nWeather","Moji\u200B Weather")){
      assertTrue(name,candidates(name,weather,other,lite).isEmpty())
      assertFalse(name,verified(name))
    }
    assertTrue(candidates("Moji Weather",other,calendar,note).isEmpty())
    assertFalse(verified("墨记天气"))
    assertFalse(verified("Mo Weather",TargetApp("com.mo.forecast","MO天气")))
    assertFalse(verified("New Weather",TargetApp("com.new.forecast","NEW天气")))
    assertFalse(verified("Mobile Weather",TargetApp("com.mobile.forecast","Mobile天气")))
    assertFalse(AppNames.corroborated("Moji Weather",weather){""})
  }

  @Test fun partialPackageNamesAndSimilarSoundingTitlesCannotProveIdentity(){
    for(pkg in listOf("other.weather","org.mojito.app","com.weather.moji_forecast","org.notmoji.weather",
        "moji","moji.weather","com.moji..app")){
      val candidate=weather.copy(packageId=pkg)
      assertEquals(listOf(candidate),candidates("Moji Weather",candidate))
      assertFalse(pkg,verified("Moji Weather",candidate))
    }
    assertFalse(verified("Moji Weather",weather.copy(title="晴空天气")))
  }

  @Test fun localChoicesAreBoundedWithoutHidingDuplicatesOrFavoringAnEarlierPrefix(){
    val duplicate=weather.copy(packageId="other.forecast")
    assertEquals(listOf(weather,duplicate),candidates("Moji Weather",weather,duplicate,weather))
    val first=TargetApp("local.main","飞行")
    val variants=(1..10).map{TargetApp("local.variant$it","飞行笔记$it")}
    val result=AppNames.candidates("飞行",variants+first,::romanize)
    assertEquals(5,result.size)
    assertEquals(first,result.first())
    val meituan=TargetApp("com.sankuai.meituan","美团")
    assertEquals(listOf(meituan),candidates("Meituan",other,meituan))
    assertFalse(verified("Meituan",meituan))
  }

  private fun choices(step:GoalStep,apps:List<TargetApp>,words:String="打开 "+step.target)=
    checkNotNull(TaskRouter.unresolved(listOf(step),apps,words,false,::romanize)).choices.map{it.name}

  @Test fun translatedChoicesRemainLocalAndRequireAnExplicitSelection(){
    val apps=listOf(lite,other,calendar,weather)
    val open=GoalStep("open","Moji Weather")
    val read=GoalStep("phone",open.target,"inspect","核对天气")
    for(step in listOf(open,read)){
      assertEquals(listOf(weather.title,lite.title),choices(step,apps))
      assertTrue(choices(step,apps,"打开其他应用").isEmpty())
      assertNull(TaskRouter.bind(step.target,apps,"打开 "+step.target))
    }
    assertEquals(weather,TaskRouter.bind(weather.title,apps,"打开 "+weather.title))
    assertTrue(choices(read.copy(lookup=LookupTarget("contact","小林")),apps).isEmpty())
    assertTrue(choices(read.copy(lookup=LookupTarget("file","文件")),apps).isEmpty())
    assertTrue(choices(read.copy(value="other"),apps).isEmpty())
    assertTrue(choices(open.copy(target="Unknown Weather"),apps).isEmpty())
  }

  @Test fun aMissingCategoryOffersOnlySafeDistinctRebindableLauncherLabels(){
    val candidates=listOf(calendar,weather,lite,other,other.copy(packageId="another.forecast"),
      TargetApp("com.tencent.mm","微信天气"),TargetApp("org.fake.payment","天气支付"),
      TargetApp("org.untrusted","天气验证码"),TargetApp("org.unsafe","天气1234567890123456"))
    for(target in listOf("weather","天气")){
      val request=GoalStep("phone",target,"inspect","读取温度")
      val names=choices(request,candidates,"查天气")
      assertEquals(listOf(weather.title,lite.title),names)
      assertNull(TaskRouter.bind(target,candidates,"查天气"))
      assertTrue(choices(request,candidates,"打开日历").isEmpty())
    }
    val many=(1..9).map{TargetApp("local.forecast$it","地点天气$it")}
    val result=choices(GoalStep("open","weather"),many,"打开天气")
    assertEquals(5,result.size)
    assertEquals(5,result.distinct().size)
    assertTrue(result.all{TaskRouter.bind(it,many,it)!=null})
  }
}
