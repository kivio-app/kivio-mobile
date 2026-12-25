package app.kivio.agent

/** The companion package never declares an installer or exposes APK content. */
internal class PhoneUpdates {
  fun cancel()=Unit
  fun selected(uri:android.net.Uri?)=Unit
  fun start(activity:android.app.Activity, op:String, ticket:String, requestCode:Int, resolve:(String)->Unit){
    resolve("""{"status":"unavailable"}""")
  }
}
