package app.kivio.agent

import org.json.JSONObject

/** A read-only fallback for a completed answer that native card references
 * could not establish. It cannot run an action or turn a question into one. */
internal class PublicReadSession(val step:Int,val goal:String,val objective:String) {
  private val frames=PublicReadFrames()
  private var pending:String?=null
  private val reviewed=mutableSetOf<Int>()
  private var verified:Pair<Decision,List<String>>?=null

  fun observe(before:ObservedPage,now:ObservedPage,reading:ScreenReading?=null,stableImage:Boolean=false){
    frames.record(step,goal,before,now,reading,stableImage)
  }

  @Synchronized fun propose(d:Decision,page:ObservedPage):Boolean{
    if(d.type!="done" || d.value.isBlank() || PostEvidence.incomplete(d.value) || reviewed.size>=2)return false
    val pages=frames.snapshot(step,goal,page)
    if(pages.isEmpty() || !reviewed.add(pages.toSet().hashCode()))return false
    pending=d.value
    return true
  }

  fun pages(page:ObservedPage)=frames.snapshot(step,goal,page)

  // Only the exact decision object created after checking the reviewed
  // excerpts can consume this result. Planner JSON has no such capability.
  fun review(page:ObservedPage,run:(String,JSONObject)->JSONObject):Decision?{
    val answer=synchronized(this){
      verified=null
      pending.also{pending=null}
    }?:return null
    val source=pages(page)
    if(source.isEmpty())return null
    val quotes=try{
      PublicReadReview.review(goal,objective,answer,source){rule,input->
        AgentTiming.PUBLIC_REVIEW.measure{run(rule,input)}
      }
    }catch(e:java.util.concurrent.CancellationException){throw e}
    catch(_:Exception){ AgentTiming.PUBLIC_REVIEW_ERROR.mark();return null }
    if(quotes.isEmpty()){AgentTiming.PUBLIC_REVIEW_MISS.mark();return null}
    AgentTiming.PUBLIC_REVIEW_MATCH.mark()
    return Decision("done",value=answer).also{decision->synchronized(this){verified=decision to quotes}}
  }

  @Synchronized fun consume(d:Decision,before:ObservedPage,now:ObservedPage):List<String>?{
    val (made,quotes)=verified?:return null
    if(d!==made)return null
    verified=null
    if(before.app!=now.app || before.window!=now.window || pages(before).isEmpty() || pages(now).isEmpty())return null
    return quotes
  }
}
