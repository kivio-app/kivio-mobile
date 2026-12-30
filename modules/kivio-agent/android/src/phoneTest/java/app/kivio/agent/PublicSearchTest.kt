package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PublicSearchTest {
  @Test fun publicQuerySyntaxIsTheSameAtPlanningAndRefinement(){
    val site="reference.dev"
    val ask="请比较 forest.lookup() 和 config.py 的写法。"
    val base="forest.lookup config.py"
    for(host in listOf("",site)){
      val prompt=if(host.isEmpty())ask else ask+"只查 $host。"
      fun plan(value:String)=PublicSearch.planned(GoalStep("search","网页",value,requiredSite=host),prompt)
      val first=plan(base)
      val packet=JSONObject().put("site",host).put("originalQuery",first.text)
        .put("canQuery",true).put("remaining",2).put("sources",JSONArray())
      fun retry(value:String)=WebTools.decode(JSONObject().put("tool","search_web")
        .put("query",value),packet,first.intent)?.optString("query")
      for(value in listOf("Syntax: how does lookup(value) work?", "Do we need config.py?", "When is “config.py” required (optional modules)?",
          "forest.lookup(value, mode) usage", "「forest.lookup()」和【config.py】有什么区别？",
          "config.py forest.read_tree examples", "‘config.py’ – syntax; version 2.0!")){
        val q=plan(value)
        assertTrue(value,q.siteAllowed() && q.canSwitchIndex)
        assertEquals(value,q.publicWords)
        assertEquals(value,retry(value))
      }
      for(bad in listOf("config.py?download","config.py/guide","config.py (www.outside.dev)",
          "forest.lookup() //outside.dev","other.local()", "www.read_tree", "unknown.dev/read_tree", "forest.password_dump",
          "config.py password", "Bearer abc", "config.py private messages","config.py 192.168.0.1")){
        assertFalse(bad,plan(bad).siteAllowed())
        assertNull(bad,retry(bad))
      }
      for(bad in listOf("https://outside.dev","visitor@reference.dev","api_key=abc","token hidden")){
        assertFalse(bad,PublicLookup.valid("网页",bad) && plan(bad).siteAllowed())
        assertNull(bad,retry(bad))
      }
      // A typed query can contain new names, but cannot change the bound site.
      val plain=plan("library syntax")
      val follow=packet.put("originalQuery",plain.text)
      fun inferred(value:String)=WebTools.decode(JSONObject().put("tool","search_web")
        .put("query",value),follow,plain.intent)?.optString("query")
      assertEquals("How does lookup(value) work?",inferred("How does lookup(value) work?"))
      assertEquals("forest.read_tree()",inferred("forest.read_tree()"))
      assertEquals("forest.lookup()",inferred("forest.lookup()"))
      assertEquals("TreeView.findNode",inferred("TreeView.findNode"))
      for(term in listOf("config.py", "forest.lookup", "other.dev()", "OtherName.DeV",
          "TreeView.findNode.dev()", "outside.dev.lookup()", "C# std::vector List<String> <argument>",
          "command help syntax", "请问 2026 年如何申请开放日")){
        assertEquals(term,inferred(term))
        assertEquals(host,plan(term).requiredSite)
      }
      for(bad in listOf("other.local()", "www.other.dev", "other.dev/path", "site:other.dev abc",
          "other.dev:5000", "https://outside.dev", "Bearer abc"))
        assertNull(bad,inferred(bad))
    }
  }

  @Test fun onlyAnExactRepeatedHostCanBeRemovedFromScopedTerms(){
    val host="reference.dev"
    val step=GoalStep("search","网页","museum hours from REFERENCE.dev",requiredSite=host)
    val q=PublicSearch.planned(step,"只查 reference.dev 的博物馆开放时间。")
    assertTrue(q.siteAllowed() && q.canSwitchIndex)
    assertEquals("site:reference.dev museum hours from",q.text)
    assertEquals("museum hours from",q.publicWords)
    val packet=JSONObject().put("site",host).put("originalQuery",q.text)
      .put("canQuery",true).put("remaining",2).put("sources",JSONArray())
    assertEquals("museum hours from",WebTools.decode(JSONObject().put("tool","search_web")
      .put("query",step.value),packet,q.intent)?.optString("query"))
    for(raw in listOf(host,"museum hours from mirror.reference.dev","museum reference.dev/hours",
        "museum reference.dev?hours","museum site:outside.dev","site:reference.dev museum site:reference.dev")){
      assertNull(raw,PublicSearch.scopedTerms(raw,host))
    }
  }

  @Test fun aValidatedHostDoesNotConsumeThePublicKeywordBudget(){
    val site="documentation.beacon.dev"
    val words="catalog ".repeat(39)+"editions"
    assertEquals(PublicWeb.MAX_QUERY_CHARS,words.length)
    fun plan(text:String)=PublicSearch.planned(GoalStep("search","网页",text,requiredSite=site),"核实公开版本")
    val scoped=plan(words)
    assertEquals(words,scoped.publicWords)
    assertTrue(scoped.siteAllowed() && scoped.canSwitchIndex)
    assertTrue(PublicLookup.valid("网页",scoped.text))
    for(bad in listOf(words+"x",words+" site:another.dev",words.dropLast(9)+" password",words.dropLast(7)+" @email"))
      assertFalse(PublicLookup.valid("网页",bad) && plan(bad).siteAllowed())
    assertFalse(PublicLookup.valid("网页",words+"x"))
    assertFalse(PublicLookup.valid("网页","site:localhost "+words))
    assertFalse(PublicLookup.valid("网页","site:beacon.dev site:other.dev "+words.take(76)))
  }

  @Test fun searchSymbolsStayInTheReviewGoalWithoutExposingOtherAddresses(){
    val goal="Compare forest.lookup and trail.find by lookup order"
    val step=GoalStep("search","网页","forest.lookup trail.find",goal,requiredSite="reference.dev")
    val planned=PublicSearch.planned(step,goal)
    assertTrue(planned.siteAllowed())
    assertEquals(goal,planned.objective)
    assertFalse("unrelated.dev" in PublicSearch.planned(step.copy(objective=goal+" unrelated.dev"),goal).objective.orEmpty())
    assertFalse("password" in PublicSearch.planned(step.copy(objective=goal+" password"),goal).objective.orEmpty())
    assertFalse("forest.lookup" in ResearchReview.publicExtract(goal,320))
  }

  @Test fun plannerSiteCanNarrowSearchForTheUsersSymbolsWithoutClaimingAPublisher(){
    val site="docs.python.org"
    val ask="请比较 Python 3.11 中 os.path.join 和 pathlib.Path.joinpath 的行为，附官方出处。"
    fun query(text:String,prompt:String=ask,host:String=site)=PublicSearch.planned(
      GoalStep("search","网页",text,requiredSite=host,purpose="Compare the documented behavior"),prompt)
    for(words in listOf("os.path.join pathlib.Path.joinpath","os.path.join","pathlib.Path.joinpath 3.11")){
      val q=query(words)
      assertTrue(words,q.siteAllowed() && q.canSwitchIndex)
      assertEquals("site:$site $words",q.text)
      assertEquals(words,q.publicWords)
      assertNull(q.intent?.purpose)
      assertFalse(q.allowService)
      assertFalse(q.copy(text="site:outside.dev $words").siteAllowed())
    }
    for(bad in listOf("os.path.join another.local","os.path.join/test","other.path.join?value","site:outside.dev os.path.join")){
      assertFalse(bad,query(bad).siteAllowed())
    }
    assertFalse(query("os.path.join","只查 reference.dev 的 os.path.join 说明。").siteAllowed())
    assertFalse(query("os.path.join","不要联网。$ask").siteAllowed())
    val files="请核实 1.2.3 版的 config.py 和 README.md，附官方出处。"
    assertTrue(query("config.py README.md 1.2.3",files).siteAllowed())
    val publisher="从 Orbit.xyzq 官网核对 1.2.3 的 config.py 和 README.md。"
    val terms="Orbit.xyzq 1.2.3 config.py README.md"
    assertFalse(query(terms,publisher,"other.dev").siteAllowed())
    val matched=query(terms,publisher,"orbitxyzq.dev")
    assertTrue(matched.siteAllowed())
    assertEquals("Orbitxyzq 1.2.3 config.py README.md",matched.publicWords)
  }

  @Test fun dottedTermsAreSubjectsUnlessTheUserGivesThemASourceRole(){
    val step=GoalStep("search","网页","library documentation","公开用法")
    val prompts=listOf(
      """player.cf "ObjectReference.AddItem" 书的RefID 1我随便搜就搜到了，你怎么搜不到""",
      "请上网查 config.py 的加载顺序","请上网查 README.md 的语法","请在网上查找如何更改 main.rs 里的设置",
      "Search for guidance on config.py","请上网查 socket.io 的使用方法","Search the web for build.sh syntax",
      "調べてください Settings.ini と config.toml の違い","请上网查 player.cf 的含义")
    for(prompt in prompts){
      val q=PublicSearch.planned(step,prompt)
      assertTrue(prompt,q.siteAllowed() && q.canSwitchIndex)
      assertEquals(step.value,q.text)
      assertTrue(q.requiredSite.isEmpty())
      assertFalse(q.allowService)
      assertNull(PublicSearch.requestedHost(prompt))
      assertTrue(prompt,PublicSearch.planned(step.copy(requiredSite="reference.dev"),prompt).siteAllowed())
    }
  }

  @Test fun onlyTheUserDesignatedSourcesCanBindInAMixedQuestion(){
    fun query(prompt:String,host:String)=PublicSearch.planned(
      GoalStep("search","网页","Library documentation",requiredSite=host),prompt)
    for(prompt in listOf("查询 player.cf 的公开资料，仅限 python.org","只查 python.org 上的 config.py 说明",
        "在 python.org 核实 README.md 的语法","Look up build.sh only on python.org.",
        "Search python.org only for build.sh","查 main.rs 的用法，来源：python.org",
        "python.org 核实发布日期","python.org のみで確認してください","python.org에서만 확인해 주세요")){
      val q=query(prompt,"python.org")
      assertTrue(prompt,q.siteAllowed() && q.canSwitchIndex)
      for(wrong in listOf("","other.dev","python.org.other.dev","player.cf","config.py","build.sh","main.rs")){
        assertFalse("$prompt $wrong",query(prompt,wrong).siteAllowed())
      }
    }
    for(prompt in listOf("Only use https://beacon.org/ to check museum hours",
        "Search for the museum schedule only at beacon.org","Look up README.md, source:beacon.org")){
      assertFalse(query(prompt,"elsewhere.dev").siteAllowed())
    }
    val list="仅从 docs.beacon.org 和 atlas.dev 核实 config.py 的加载顺序。"
    for(site in listOf("docs.beacon.org","atlas.dev"))assertTrue(query(list,site).siteAllowed())
    for(site in listOf("","beacon.org","config.py","outside.dev"))assertFalse(query(list,site).siteAllowed())
    assertTrue(query("查 site:beacon.org 的 config.py 文档","beacon.org").siteAllowed())
    assertFalse(query("查 site:beacon.org 的 config.py 文档","config.py").siteAllowed())
  }

  @Test fun literalTermsCannotOverridePrivacyAndSourceRestrictions(){
    val step=GoalStep("search","网页","library documentation")
    for(prompt in listOf("不要联网。","只在应用内查。","不要搜索。","查我的密码。",
        "Do not search the web.","Use app-only search.","联系 foo@beacon.org。","只查 site:beacon.org。")){
      val q=PublicSearch.planned(step,prompt+"解释 config.py 的用法")
      assertFalse(prompt,q.siteAllowed() || q.canSwitchIndex || q.allowService)
    }
    for(source in listOf("https://beacon.org/page","beacon.org/path","site:beacon.org","x.com","www.beacon.org")){
      val q=PublicSearch.planned(step,"请上网查 $source 的 config.py 说明")
      assertFalse(source,q.canSwitchIndex || q.allowService)
    }
  }

  @Test fun namedSiteKeepsTheModelQuerySeparateFromDeviceAndResponseInstructions(){
    val device=GoalStep("phone","Calculator","inspect","读取菜单前两项")
    val lookup=GoalStep("search","网页","Python 86.42.0 release date","核对正式版发布日期",requiredSite="python.org")
    val prompt="请打开系统计算器，只读查看右上角更多菜单中前两项的英文原文，不做计算或修改。"+
      "同时只查 python.org 是否已公布 Python 86.42.0 正式版的发布日期。没有就留空，不用追问。"
    val query=TaskResearch.queries(GoalPlan(listOf(device,lookup)),prompt,true).single()
    assertTrue(query.siteAllowed() && query.canSwitchIndex && query.requireBody)
    assertFalse(query.allowService)
    assertEquals("site:python.org ${lookup.value}",query.text)
    assertEquals(lookup.value,query.publicWords)
    assertEquals(lookup.objective,query.objective)
    val good=PublicHit("Release","https://www.python.org/downloads/")
    val other=PublicHit("Release","https://python.org.outside.dev/downloads/")
    assertEquals(listOf(good),query.scoped(PublicPage(query.source,query.text,listOf(other,good))).hits)
  }

  @Test fun namedSiteCannotBeDroppedOrTransferredByAPlan(){
    val lookup=GoalStep("search","网页","Beacon museum hours","开馆时间",requiredSite="beacon.org")
    val prompt="只查BEACON.ORG的开放时间。无需补充说明，不用问我。"
    val query=PublicSearch.planned(lookup,prompt)
    assertTrue(query.siteAllowed() && query.canSwitchIndex)
    assertEquals(query,PublicSearch.planned(lookup.copy(requiredSite="",value="site:beacon.org Beacon museum hours"),prompt))
    for(site in listOf("","other.org","notbeacon.org","beacon.org.outside.dev")){
      assertFalse(site,PublicSearch.planned(lookup.copy(requiredSite=site),prompt).siteAllowed())
    }
    for(veto in listOf("不要联网。","禁止搜索。","不用这个网站。","排除 beacon.org。","只在应用内查。",
        "还有我的密码。","Do not search online.","Avoid this website.")){
      val denied=PublicSearch.planned(lookup,prompt+veto)
      assertFalse(veto,denied.siteAllowed() || denied.canSwitchIndex || denied.allowService)
    }
    assertFalse(PublicSearch.planned(lookup.copy(value="Beacon private messages"),prompt).siteAllowed())
    assertFalse(PublicSearch.planned(lookup,"查 https://beacon.org/news 的开放时间，不用追问。").canSwitchIndex)
    assertTrue(PublicSearch.planned(lookup.copy(requiredSite="nodejs.org",value="Nodejs release"),"查 Node.js 正式版").siteAllowed())
  }

  @Test fun publisherOfANamedProductDoesNotSelectAnIndex(){
    for(name in listOf("Google Cloud","Bing Maps")){
      val prompt="请查 $name 的更新公告"
      val step=GoalStep("search","网页","$name releases",prompt)
      assertTrue(PublicSearch.planned(step,prompt).canSwitchIndex)
      assertFalse(PublicSearch.planned(step,"请用 "+name.substringBefore(" ")+" 搜索").canSwitchIndex)
    }
  }

  @Test fun aRequestToReadTheOfficialSiteSurvivesAShortenedProposal(){
    val step=GoalStep("search","网页","Verdant Hall","介绍")
    assertTrue(PublicSearch.planned(step,"请读官网介绍，告诉我这个场馆有什么用途。").requireBody)
    assertFalse(PublicSearch.planned(step,"不用读官网，只看摘要").requireBody)
  }

  private val x=TargetApp("com.twitter.android","X")
  private val reddit=TargetApp("com.reddit.frontpage","Reddit")
  private val web=GoalPlan(listOf(GoalStep("search","网页","site:x.com Acme 最新更新")))
  private fun resolved(plan:GoalPlan,prompt:String,vararg apps:TargetApp):GoalPlan {
    val candidates=PublicSearch.candidates(plan,prompt)
    if(candidates.isEmpty())return plan
    return PublicSearch.route(plan,prompt,TaskRouter.options(candidates,apps.toList()))
  }

  @Test fun explicitlyNamedPlatformBindsLocallyEvenIfPlannerChoseWeb(){
    for(prompt in listOf("在 X 上查 Acme 浏览器更新了什么","上推特里找 Acme 的新功能","check Acme browser updates on Twitter",
                         "search x for Acme releases","XでAcmeの更新を調べて")){
      val fixed=resolved(web,prompt,x,reddit)
      val step=fixed.steps.single()
      assertEquals(prompt,"phone",step.tool)
      assertEquals("inspect",step.value)
      assertEquals(prompt,step.objective)
      assertNull(step.lookup)
      assertEquals(x,TaskRouter.resolve(fixed.steps,listOf(x,reddit),prompt).single().app)
    }
    assertTrue(GoalPlan.rule.contains(PublicSearch.RULE))
  }

  @Test fun siteOrUserAloneCannotSelectAnApp(){
    for(prompt in listOf("搜索 Acme 的更新","在 Xbox 上查 Acme","不要在 X 上搜","别在 X 上查 Acme","去 X 网页版查 Acme",
      "check Acme on X using a browser","look on X and Reddit for news","在 Excel 上查数字","在 X.com 上找帖子")){
      assertSame(prompt,web,resolved(web,prompt,x,reddit))
    }
    val prompt="在 X 上找 Acme 更新"
    for(apps in listOf(listOf(reddit),listOf(TargetApp("other","X")),listOf(x,x),listOf(x,TargetApp("other","X"))))
      assertSame(web,resolved(web,prompt,*apps.toTypedArray()))
    for(query in listOf("site:reddit.com X","site:x.com.evil.invalid Acme","Nexus Acme","site:x.com site:other.com Acme")){
      val unrelated=GoalPlan(listOf(GoalStep("search","网页",query)))
      assertSame(unrelated,resolved(unrelated,prompt,x))
    }
    val parallel=web.copy(steps=web.steps+GoalStep("search","GitHub","Acme"))
    assertSame(parallel,resolved(parallel,prompt,x))
  }

  @Test fun namedSitesAreInterchangeableOnlyWithinTheChosenPlatform(){
    val prompt="在 x 上搜 Acme 帖子"
    for(query in listOf("Acme Twitter","site:twitter.com Acme","Acme 推特")){
      val plan=GoalPlan(listOf(GoalStep("search","网页",query)))
      val chosen=resolved(plan,prompt,x.copy(title="Twitter"))
      assertEquals("x",chosen.steps.single().target)
    }
    val forum=GoalPlan(listOf(GoalStep("search","网页","site:reddit.com Acme")))
    assertEquals("Reddit",resolved(forum,"read Acme news on Reddit",reddit,x).steps.single().target)
    assertFalse(PublicLookup.valid("网页","@Acme"))
  }

  @Test fun currentVersionRequestSurvivesAnAbbreviatedSearchTerm(){
    val step=GoalStep("search","网页","Aurora release notes")
    for(prompt in listOf("帮我看看Aurora更新到什么版本了，网上搜一下，还有x上找一下",
        "Aurora 升级到第几版了","What version is Aurora on?", "查 Aurora 版本号")){
      val query=PublicSearch.query(step,prompt,false)
      assertTrue(prompt,query.latest)
      assertEquals(step.value,query.text)
    }
    for(prompt in listOf("Aurora 2020 年更新到什么版本了","上个月 Aurora 更新到什么版本了",
        "What version of Aurora was released last year?","查 Aurora 更新日志","我安装的 Aurora 是什么版本")){
      assertFalse(prompt,PublicSearch.query(step,prompt).latest)
    }
  }

  @Test fun devicePlanKeepsItsSurfaceAndObjectiveWhenProviderUsedAnAlias(){
    val step=GoalStep("phone","Twitter","inspect","Read the Acme changes","visible")
    val plan=GoalPlan(listOf(step))
    val prompt="Read Acme changes on X"
    assertEquals(step.copy(target="X"),resolved(plan,prompt,x).steps.single())
    val generic=plan.copy(steps=listOf(step.copy(target="social")))
    assertEquals(step.copy(target="X"),resolved(generic,prompt,x,reddit).steps.single())
    assertNull(TaskRouter.bind(resolved(generic,prompt,reddit).steps.single().target,listOf(reddit),prompt))
  }

  @Test fun omittedPlatformCanUseTheInstalledAppOnlyForTheOriginalTopic(){
    val prompt="在 X 上帮我查 Aside 浏览器的更新内容"
    val terms=GoalStep("search","网页","Aside browser updates")
    val plan=GoalPlan(listOf(terms))
    val fixed=resolved(plan,prompt,x,reddit)
    assertEquals(GoalStep("phone","X","inspect",prompt),fixed.steps.single())
    assertSame(plan,resolved(plan,prompt,reddit))
    assertSame(plan,resolved(plan,"在 X 网页版查 Aside 浏览器",x))
    assertSame(plan,resolved(plan,"去 X 查 Edge 浏览器",x))
    for(query in listOf("site:reddit.com Aside","Acme Aside","browser updates","Aside Reddit")){
      val other=GoalPlan(listOf(terms.copy(value=query)))
      assertSame(query,other,resolved(other,prompt,x))
    }
    assertEquals(PublicLookup.PostAccess.REQUIRED_X,PublicSearch.query(terms,prompt).posts)
    assertEquals(PublicLookup.PostAccess.EMBEDDED,PublicSearch.query(terms,prompt,false).posts)
    assertEquals(PublicLookup.PostAccess.EMBEDDED,PublicSearch.query(terms,"查全网包括在 X 上的 Aside 资讯").posts)
    assertEquals(PublicLookup.PostAccess.DENIED,PublicSearch.query(terms,"不要在 X 上查 Aside").posts)
  }
}
