package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CompoundAppTest {
  private val brand=TargetApp("com.google.android.googlequicksearchbox","Google")
  private val maps=TargetApp("com.google.android.apps.maps","Maps")
  private val weather=TargetApp("com.huawei.android.totemweather","天气")
  private val apps=listOf(brand,maps,weather)
  private fun labels(list:List<TargetApp>)=list.map{it.packageId to it.title}
  private fun route(goal:String,list:List<TargetApp> = apps)=
    DeviceSubject.Route.bind("chat",goal,null,TaskRouter.readNames(goal,list,labels(list))){error("no default")}

  @Test fun followUpCarriesFullNameAndRechecksTheSamePackage(){
    for(name in listOf("Google 地图","Google Maps","google　地圖")){
      val goal="请用 $name 搜一下你首选的那个博物馆。只查看地点，不要导航。"
      val route=checkNotNull(route(goal))
      assertEquals(name,route.target)
      assertEquals(maps.packageId,route.packageId)
      assertEquals(maps,TaskRouter.bind(name,apps,goal))
      for(short in listOf("Google","Maps","地图"))assertNull(TaskRouter.bind(short,apps,goal))
      val rows=JSONArray().put(JSONObject().put("prompt","推荐两处展馆")
        .put("text","首选：国立科学博物館，备选：日本科学未来館。").put("calls",JSONArray()))
      val history=checkNotNull(RecentDialogue.capture(rows,"chat",reply=goal))
      val prior=checkNotNull(history.read("chat"))
      val proposal=checkNotNull(route.propose(prior,history){_,input->
        assertEquals(name,JSONObject(input).getString("app"))
        assertFalse(maps.packageId in input || weather.title in input)
        """{"find":"国立科学博物館"}"""
      })
      val plan=DeviceSubject.resolve(GoalPlan.decode(proposal.raw),proposal.raw,goal,"chat",prior,history,route)
      val subject=checkNotNull(plan.subject)
      assertEquals("国立科学博物館",subject.name)
      assertNotNull(SearchSubject.bind(subject,"chat",goal,maps))
      assertNull(SearchSubject.bind(subject,"other",goal,maps))
      assertNull(SearchSubject.bind(subject,"chat",goal,brand))
      assertNull(SearchSubject.bind(subject,"chat",goal,TargetApp("other.maps",name)))
    }
  }

  @Test fun registeredPublisherAndCategoryMustAgreeAcrossLocales(){
    assertEquals(weather,TaskRouter.bind("Huawei Weather",apps,"Use Huawei Weather"))
    val calendar=TargetApp("com.google.android.calendar","Calendar")
    assertEquals(calendar,TaskRouter.bind("Google 日历",apps+calendar,"打开 Google 日历"))
    assertNull(TaskRouter.bind("Google Weather",apps,"打开 Google Weather"))
    assertFalse(AppNames.qualified(maps.copy(title="Other Maps"),"Google Maps"))
    assertFalse(AppNames.qualified(maps.copy(title="Maps Pro"),"Google Maps"))
    assertFalse(AppNames.qualified(TargetApp("org.google.something","Maps"),"Google Maps"))
    assertEquals(listOf("Huawei Weather","Google 地图"),
      TaskRouter.availableCandidates(listOf("Huawei Weather","Google 地图","Other Maps"),apps))
  }

  @Test fun noSilentFallbackWhenAppMissingExcludedOrAmbiguous(){
    val goal="请用 Google Maps 搜一下第一项"
    assertNull(route(goal,listOf(brand)))
    assertNull(route(goal,apps+TargetApp("org.example.copy","Google Maps")))
    assertNull(route("用 Google Maps 和 Huawei Weather 查找这个地点"))
    assertNull(route("用 Google Maps 和 Google 搜一下第一项"))
    val refusal="不要用 Google Maps 搜一下第一项"
    val declined=checkNotNull(route(refusal))
    val recent=checkNotNull(RecentDialogue.capture(JSONArray().put(JSONObject()
      .put("prompt","列出候选").put("text","North Bay")), "chat",reply=refusal))
    assertEquals(DeviceSubject.EXPAND,declined.propose(checkNotNull(recent.read("chat")),recent){_,_->
      """{"other":true}"""
    }?.raw)
    assertTrue(TaskRouter.readNames(goal,apps,labels(listOf(brand))).isEmpty())
    assertTrue(AppNames.compounds("https://example.org/Google Maps",apps).isEmpty())
    assertNull(TaskRouter.bind("Google",listOf(brand),goal))
  }

  @Test fun anOperationWithAnObjectIsNotAnInventedProductName(){
    val reader=TargetApp("org.example.reader","Beacon")
    val full=TargetApp("org.example.other","Beacon Search")
    for(goal in listOf("在 Beacon 搜索第二张卡片上的人，只查结果，不要播放。",
      "请用 Beacon　搜索刚才那位作者","In Beacon search for the second entry")){
      assertEquals(reader,TaskRouter.bind(reader.title,listOf(reader),goal))
      assertEquals(reader.packageId,route(goal,listOf(reader))?.packageId)
      assertNull(route(goal,listOf(reader,reader.copy(packageId="second"))))
    }
    val goal="用 Beacon Search 查找这本书"
    assertEquals(full,TaskRouter.bind(full.title,listOf(reader,full),goal))
    assertNull(TaskRouter.bind(reader.title,listOf(reader,full),goal))
    assertNull(TaskRouter.bind(reader.title,listOf(reader),"打开 Beacon Search"))
    assertNull(TaskRouter.bind(reader.title,listOf(reader),"在 Beacon Maps 查找第二个位置"))
  }

  @Test fun ordinaryFullNamesAndStandaloneLaunchersRemainAvailable(){
    val exact=TargetApp("org.example.weather","Amber Weather")
    assertEquals(exact.packageId,route("用 Amber Weather 查找上面的城市",apps+exact)?.packageId)
    assertEquals(brand,TaskRouter.bind("Google",apps,"打开 Google"))
    assertEquals(maps,TaskRouter.bind("Maps",apps,"Open Maps"))
    assertEquals(labels(apps),TaskRouter.readNames("查找这个地点",apps,labels(apps)))
  }
}
