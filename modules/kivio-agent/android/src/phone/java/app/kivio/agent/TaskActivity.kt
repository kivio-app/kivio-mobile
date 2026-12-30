package app.kivio.agent

/** Receipts for the phone execution services, never input to the planner. */
internal fun RunTrace.dispatched(step:Decision,app:String,result:PageDispatch){
  when(result){
    PageDispatch.STALE->add(step.type,"failed",app,reason="stale_content")
    PageDispatch.BLOCKED->add(step.type,"failed",app)
    PageDispatch.UNKNOWN->add(step.type,"sent",app,reason="unverified")
    PageDispatch.ISSUED->add(step.type,"sent",app)
  }
}

// A result belongs to the preceding tool, not the next model proposal.
// Save it even if the next choice needs repair. Both loops have already
// checked their active turn, permissions and current app at this point.
internal fun PageProgress.observeResults(before:ObservedPage,page:ObservedPage,goal:String,
                                         english:Boolean,events:RunTrace){
  if(before.window!=page.window || before.app!=page.app ||
     !PostExcerpt.scoped(before,goal) || !PostExcerpt.scoped(page,goal))return
  searches.observe(page,goal,english,before,appSearch){
    events.postLinkResults(it,page.searchFeedback==SearchFeedback.EMPTY)
  }
  events.postPage(before,page)
}

// Only two matching, stable result headers can turn an X submission into
// a results-page receipt. That page alone never proves a matching post.
internal fun RunTrace.postPage(before:ObservedPage,page:ObservedPage){
  if(before.window!=page.window || before.app!=page.app || !PostNavigation.supports(page))return
  val query=PostResultPage.query(page)?:return
  if(!query.equals(PostResultPage.query(before),true) || before.searchFeedback!=page.searchFeedback)return
  postResults(query,page.searchFeedback==SearchFeedback.EMPTY)
}

internal fun checkReason(error:Throwable?)=when{
  error is java.util.concurrent.TimeoutException || error is java.net.SocketTimeoutException->"timeout"
  error is java.io.IOException || (error as? DecisionError)?.retryable==true->"network"
  else->"unverified"
}

/** One observation may include retries. A successful read is evidence of
 * that read alone and never verifies the user's goal or a message send. */
internal class TaskRead(private val events:RunTrace,private val app:String,image:Boolean) {
  private val kind=if(image)"vision" else "nodes"
  private val start=System.nanoTime()
  init{events.checking(kind,app)}
  fun finish(success:Boolean,error:Throwable?=null){
    if(success)events.verified(kind,app,(System.nanoTime()-start)/1_000_000L)
    else events.failed(kind,app,checkReason(error))
  }
}
