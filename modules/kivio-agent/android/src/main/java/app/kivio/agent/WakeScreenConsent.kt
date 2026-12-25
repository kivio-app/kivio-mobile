package app.kivio.agent

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** One decision for one assistant invocation. Does not retain the captured
 * screen, the model credential, or a copy of the user's question. */
internal class WakeScreenConsent(private val owner:String) {
  class Offer(val profile:String,val message:String,val expires:Long)
  private var active:Offer?=null
  private var closed=false
  private val latch=CountDownLatch(1)
  @Volatile var once=false
    private set
  @Volatile var dismissed=false
    private set

  @Synchronized fun ask(offer:Offer,now:Long):Boolean {
    if(owner.isBlank() || closed || active!=null || offer.profile.isBlank() || now>=offer.expires)return false
    active=offer
    return true
  }
  @Synchronized fun pending(turn:String,now:Long):Offer?=
    active?.takeIf{owner==turn && !closed && now<it.expires}

  @Synchronized fun approve(turn:String,offer:Offer,profile:String,now:Long,save:(()->Unit)?):Boolean {
    if(pending(turn,now)!==offer || profile!=offer.profile)return false
    save?.invoke()
    once=save==null
    close()
    return true
  }
  @Synchronized fun dismiss(turn:String) {
    if(turn!=owner || closed)return
    dismissed=true
    close()
  }
  @Synchronized fun close(){
    active=null
    closed=true
    latch.countDown()
  }
  fun responded(timeout:Long)=latch.await(timeout,TimeUnit.MILLISECONDS)
}
