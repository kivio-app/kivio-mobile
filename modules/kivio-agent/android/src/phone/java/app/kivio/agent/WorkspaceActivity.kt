package app.kivio.agent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.*

internal fun Context.launchers():List<TargetApp> {
  val intent=Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
  // The platform default can have a vendor-specific name or a localized label.
  fun preferred(category:String)=runCatching{
    packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(category),
      android.content.pm.PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
  }.getOrNull()
  val calculator=preferred(Intent.CATEGORY_APP_CALCULATOR)
  val music=preferred(Intent.CATEGORY_APP_MUSIC)
  return packageManager.queryIntentActivities(intent,0)
    .filter { it.activityInfo.exported && it.activityInfo.packageName != packageName && it.activityInfo.applicationInfo.uid%100000>=10000 }
    .map {
      val id=it.activityInfo.packageName
      TargetApp(id,it.loadLabel(packageManager).toString(),id==calculator,id==music)
    }
    .distinctBy { it.packageId }.sortedBy { it.title }
}

abstract class WorkspaceActivity : Activity() {
  protected abstract val titleText:String
  protected lateinit var frame:LinearLayout
  protected lateinit var page:LinearLayout
  protected lateinit var scroller:ScrollView
  protected fun px(n:Int)=(resources.displayMetrics.density*n+.5f).toInt()
  protected val prefs by lazy {getSharedPreferences("workspace-style",MODE_PRIVATE)}
  protected val bg by lazy {prefs.getInt("bg",0xfffdfefe.toInt())}
  protected val ink by lazy {prefs.getInt("ink",0xff202328.toInt())}
  protected val faint by lazy {prefs.getInt("faint",0xff575e69.toInt())}
  protected val line by lazy {prefs.getInt("line",0xffe2e5e8.toInt())}
  protected val blue by lazy {prefs.getInt("blue",0xff2b60ce.toInt())}
  protected val onBlue by lazy {prefs.getInt("onBlue",Color.WHITE)}
  protected val soft by lazy {prefs.getInt("soft",0xfff5f6f7.toInt())}
  protected fun surface(color:Int,stroke:Int=line) = GradientDrawable().apply {
    setColor(color);cornerRadius=px(Corners.FIELD).toFloat();setStroke(px(1),stroke)
  }
  protected fun text(value:String,size:Int=14,color:Int=ink,bold:Boolean=false)=TextView(this).apply{
    text=value;textSize=size.toFloat();setTextColor(color)
    if(bold)setTypeface(typeface,Typeface.BOLD)
    setLineSpacing(px(2).toFloat(),1f)
  }
  protected fun <T:View> add(view:T,space:Int=10,height:Int=-2):T{
    page.addView(view,LinearLayout.LayoutParams(-1,height).apply {topMargin=px(space)})
    return view
  }
  protected fun section(title:String)=add(text(title,13,faint),18)
  protected fun note(info:String)=add(text(info,13,faint))
  protected fun field(hintText:String,value:String="",single:Boolean=true)=add(EditText(this).apply{
    setTextColor(ink);setHintTextColor(faint);textSize=15f;background=surface(bg);hint=hintText
    setPadding(px(12),px(12),px(12),px(12));isSingleLine=single;setText(value)
  })
  protected fun button(label:String,primary:Boolean=false,fn:()->Unit) =
    add(text(label,15,if(primary)onBlue else ink).apply{
      gravity=Gravity.CENTER_VERTICAL or if(primary)Gravity.CENTER_HORIZONTAL else Gravity.START
      setPadding(px(13),px(9),px(13),px(9))
      minHeight=px(47);background=if(primary)surface(blue,blue) else surface(bg)
      setKivioClickListener{ fn() }
    },8)
  protected fun chooseApp(run:(TargetApp)->Unit){
    val apps=launchers()
    if(apps.isEmpty())return toast("没有找到可启动的应用")
    choiceSheet("选择应用",apps.map { it.title }) { run(apps[it]) }
  }
  protected fun toast(value:String)=kivioNotice(value)
  override fun onCreate(state:Bundle?){
    super.onCreate(state)
    frame=LinearLayout(this).apply {orientation=LinearLayout.VERTICAL;setBackgroundColor(bg)}
    val header=LinearLayout(this).apply{
      setBackgroundColor(bg);gravity=Gravity.CENTER_VERTICAL
      addView(text("‹",31).apply {contentDescription="返回";gravity=Gravity.CENTER;setKivioClickListener{finish()}},px(48),px(51))
      addView(text(titleText,19,ink,true))
    }
    frame.addView(header,-1,px(51))
    page=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(px(16),px(5),px(16),px(36))}
    scroller=ScrollView(this).kivioBar(SheetViews(this)).apply {addView(page)}
    frame.addView(scroller,-1,-1)
    frame.setOnApplyWindowInsetsListener { v,i->
      @Suppress("DEPRECATION")
      v.setPadding(i.systemWindowInsetLeft,i.systemWindowInsetTop,i.systemWindowInsetRight,i.systemWindowInsetBottom)
      i
    }
    setContentView(frame)
    if(android.os.Build.VERSION.SDK_INT>=30) window.insetsController?.setSystemBarsAppearance(
      if(Color.luminance(bg)>.45f)24 else 0,24)
  }
}
