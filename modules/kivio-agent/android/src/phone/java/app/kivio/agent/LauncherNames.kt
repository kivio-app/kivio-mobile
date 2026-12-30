package app.kivio.agent

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import java.util.Locale

/** Local suggestions only. Keep installed packages and unrequested titles
 * on the device. Every returned title must round-trip through the same
 * binding step used when the task is actually launched. */
internal object LauncherNames {
  private fun safe(name:String)=LookupTarget.accepts(name) && MessageChannel.validLabel(name) &&
    MessageChannel.from(name)==null && ClickService.valid(name) && NavigationGoal.safe(name) &&
    ScreenPrivacy.scrub(name)==name && !ScreenPrivacy.sensitiveCaption.containsMatchIn(name)

  fun matches(c:Context,names:List<String>):Map<String,List<TargetApp>> {
    val requested=names.distinct().filter(::safe).take(5)
    if(requested.isEmpty())return emptyMap()
    val apps=c.launchers().filter{ClickService.permitted(it.packageId)}
    val channels by lazy {CommunicationApps.available(c).mapTo(hashSetOf()){it.packageId}}
    return requested.associateWith{name->
      if(TaskRouter.bind(name,apps,name)!=null || apps.any{it.title.equals(name,true)})emptyList()
      else AppNames.candidates(name,apps,NameSounds::romanize).filter{app->
        safe(app.title) && !TaskRouter.knownHandler("mail",app) &&
          MessageChannel.aliases.none{it.packageId==app.packageId} &&
          TaskRouter.bind(app.title,apps,app.title)==app &&
          TaskRouter.options(listOf(app.title),apps).singleOrNull()==app.title &&
          app.packageId !in channels
      }
    }
  }

  fun confirmed(c:Context,name:String,capability:String?=null):String?{
    if(!safe(name))return null
    val apps=c.launchers().filter{ClickService.permitted(it.packageId)}
    TaskRouter.uniqueReadHandler(name,apps,capability)?.let{app->
      if(safe(app.title) && CommunicationApps.available(c).none{it.packageId==app.packageId})return app.title
    }
    if(capability!=null)return null
    val options=matches(c,listOf(name))[name].orEmpty()
    if(options.isEmpty())return null
    val localized=options.filter{localized(c,it,name)}
    if(localized.isNotEmpty())return localized.singleOrNull()?.title
    return options.singleOrNull()?.takeIf{AppNames.corroborated(name,it,NameSounds::romanize)}?.title
  }

  // Inspect only the candidate's own launcher resource. No foreign code,
  // process launch, changes to the phone's language or guessed package ID.
  private fun localized(c:Context,app:TargetApp,name:String):Boolean=try{
    val intent=Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(app.packageId)
    val launch=c.packageManager.queryIntentActivities(intent,0).singleOrNull()
    val activity=launch?.activityInfo
    if(launch==null || activity==null || !activity.exported || activity.packageName!=app.packageId ||
      launch.nonLocalizedLabel!=null || activity.nonLocalizedLabel!=null ||
      launch.resolvePackageName?.let{it!=app.packageId}==true)false else{
      val id=launch.labelRes.takeIf{it!=0}?:activity.labelRes.takeIf{it!=0}?:activity.applicationInfo.labelRes
      val pkg=c.createPackageContext(app.packageId,0)
      id!=0 && pkg.resources.getResourcePackageName(id)==app.packageId &&
        pkg.resources.getText(id).toString()==app.title &&
        listOf(Locale.ENGLISH,Locale.SIMPLIFIED_CHINESE,Locale.TRADITIONAL_CHINESE).any{locale->
          val config=Configuration().apply{setLocale(locale)}
          pkg.createConfigurationContext(config).resources.getText(id).toString().equals(name,true)
        }
    }
  }catch(_:android.content.pm.PackageManager.NameNotFoundException){false}
   catch(_:RuntimeException){false}
}
