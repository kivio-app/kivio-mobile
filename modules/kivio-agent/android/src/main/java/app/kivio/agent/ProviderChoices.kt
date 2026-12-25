package app.kivio.agent

import android.animation.ValueAnimator
import android.graphics.Color
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout

/** A single catalogue, including saved IDs the provider no longer advertises.
 * Keep the row order stable during selection. Removing a selection must not
 * make a manual ID impossible to select again before saving. */
internal class ModelChoices(saved: Collection<String>) {
  private val local = saved.toMutableSet()
  val selected = saved.toMutableSet()
  private var remote = emptyList<String>()
  private var all = saved.distinct()

  fun fetched(models: List<String>) {
    remote = models
    all = (local + selected + remote).toList()
  }

  fun add(id: String) {
    local.add(id)
    selected.add(id)
    if (id !in all) all = listOf(id) + all
  }

  val size get() = all.size

  fun matching(query: String, picked: Boolean = false): List<String> {
    val term = query.trim()
    if (term.isEmpty() && !picked) return all
    return all.filter { (!picked || it in selected) && (term.isEmpty() || ModelUse.matches(it, term)) }
  }
}

/** Has no access to an API key. The editor owns credentials and requests. */
internal class ProviderChoices(
  private val ui: SheetViews,
  private val data: ModelChoices,
  private val chat: String?,
  private val parent: LinearLayout,
  private val search: EditText,
  private val manual: EditText,
  private val update: () -> Unit,
  private val report: (String,Boolean) -> Unit,
) {
  private val picked = data.selected
  private val fetch = ui.chip(ui.t("拉取模型","Fetch models"),true){}
  private val enter = ui.chip(ui.t("手动添加","Enter ID")){}
  private val entry = ui.row()
  private val summary = ui.row()
  private val count = ui.label("",13,ui.secondary)
  private val chooseAll = ui.label(ui.t("全选","Select all"),14,ui.blue,true)
  private val filter = ui.label("",13,ui.secondary,true)
  private val rows = ui.column()
  private var limit = 40
  private var onlyPicked = false
  var query: () -> Unit = {}

  init {
    with(ui) {
      val tools = parent.put(row(),48,top=2)
      tools.put(fetch,-1,0,1f)
      tools.put(enter,-1,0,1f,start=10)
      fetch.setKivioClickListener { query() }
      enter.setKivioClickListener {
        val show = entry.visibility != View.VISIBLE
        entry.visibility = if (show) View.VISIBLE else View.GONE
        enter.text = if (show) t("取消添加","Cancel") else t("手动添加","Enter ID")
        if (show) {
          manual.requestFocus()
          manual.post { if(manual.isShown) context.getSystemService(InputMethodManager::class.java)
            ?.showSoftInput(manual,InputMethodManager.SHOW_IMPLICIT) }
        } else {
          manual.text.clear()
          manual.clearFocus()
          report("",false)
          context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(parent.windowToken,0)
        }
      }
      entry.visibility = View.GONE
      entry.background = fill(soft,Corners.FIELD)
      parent.put(entry,top=12)
      entry.put(manual,-2,0,1f)
      entry.put(label(t("添加","Add"),15,blue,true).apply {
        gravity=Gravity.CENTER
        setKivioClickListener { addManual() }
      },48,68)
      manual.setOnEditorActionListener { _,action,_ -> action==EditorInfo.IME_ACTION_DONE && addManual() }
      parent.put(search,top=12)
      search.onEdit { limit=40; render() }
      parent.put(summary,52,top=2)
      filter.gravity=Gravity.CENTER
      filter.setPadding(px(12),0,px(12),0)
      filter.setKivioClickListener {
        onlyPicked=!onlyPicked
        limit=40
        render()
      }
      summary.put(filter,36,-2)
      summary.put(count,-2,0,1f,start=10)
      chooseAll.gravity=Gravity.END or Gravity.CENTER_VERTICAL
      chooseAll.setKivioClickListener {
        picked.addAll(data.matching(search.text.toString()))
        render()
      }
      summary.put(chooseAll,46,-2)
      chooseAll.setPadding(px(12),0,px(6),0)
      rows.clipToOutline=true
      parent.put(rows,top=2)
    }
  }

  fun loading(busy:Boolean) {
    fetch.isEnabled=!busy
    fetch.alpha=if(busy).6f else 1f
    fetch.text=when {
      busy -> ui.t("正在拉取…","Fetching…")
      else -> ui.t("拉取模型","Fetch models")
    }
  }

  fun catalog(items:List<String>) {
    data.fetched(items)
    onlyPicked=false
    limit=40
    render()
  }

  fun addManual():Boolean {
    val id=manual.text.toString().trim()
    if(!modelIdValid(id)){
      report(ui.t("请输入有效的模型 ID","Enter a valid model ID."),true)
      return false
    }
    data.add(id)
    manual.text.clear()
    if(search.length()>0) search.text.clear()
    ui.context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(parent.windowToken,0)
    manual.clearFocus()
    entry.visibility=View.GONE
    enter.text=ui.t("手动添加","Enter ID")
    report("",false)
    render()
    return true
  }

  private fun counts(visible:List<String>)=with(ui) {
    update()
    filter.text=t("已选 ${picked.size}","Selected ${picked.size}")
    filter.isSelected=onlyPicked
    filter.contentDescription=if(onlyPicked)t("显示全部模型","Show all models")
      else t("只看已选模型","Show selected models")
    filter.background=fill(if(onlyPicked)blue else soft,Corners.PILL)
    filter.setTextColor(if(onlyPicked)onBlue else ink)
    count.text=if(onlyPicked)"" else t("共 ${visible.size} 个","${visible.size} models")
    chooseAll.visibility=if(!onlyPicked && visible.any { it !in picked }) View.VISIBLE else View.GONE
  }

  fun render():Unit=with(ui) {
    if(picked.isEmpty())onlyPicked=false
    val visible=data.matching(search.text.toString(),onlyPicked)
    counts(visible)
    search.visibility=if(data.size>0)View.VISIBLE else View.GONE
    summary.visibility=search.visibility
    rows.removeAllViews()
    rows.background=if(visible.isNotEmpty())outline(Corners.CARD) else null
    rows.setPadding(px(1),px(1),px(1),px(1))
    if(visible.isEmpty()){
      val value=when {
        data.size==0 -> t("从服务商获取列表，或输入模型 ID。","Fetch a list from this provider or enter a model ID.")
        search.text.toString().trim().lowercase() in setOf("decision","decisions","决策","决策模型","gpt-6-luna") && !onlyPicked ->
          t("列表中没有匹配的模型。普通对话模型也可以规划任务。","No matching models. Chat models can also plan tasks.")
        else -> t("没有匹配的模型","No matching models")
      }
      rows.put(label(value,14,secondary).apply {
        gravity=Gravity.CENTER
        setPadding(px(12),px(16),px(12),px(16))
      })
      return@with
    }
    for((index,id) in visible.take(limit).withIndex()) {
      if(index!=0)rows.put(View(context).apply{setBackgroundColor(line)},1,start=15)
      val item=rows.put(row().apply{
        minimumHeight=px(52)
        setPadding(px(15),px(10),px(14),px(10))
        isFocusable=true
      })
      val usage=ModelUse.of(id)
      val summaryText=when {
        id==chat -> t("当前对话","In chat")
        usage!=ModelUse.CHAT -> t(usage.title,usage.shortLabel)
        else -> ""
      }
      val text=item.put(label(id,15,ink,true).apply {
        setSingleLine(true)
        ellipsize=TextUtils.TruncateAt.MIDDLE
      },-2,0,1f)
      if(summaryText.isNotBlank())item.put(label(summaryText,12,secondary).apply{
        setPadding(px(9),px(4),px(9),px(4))
        background=fill(soft,Corners.PILL)
      },-2,-2,start=5)
      val indicator=item.put(ImageView(context).apply{
        scaleType=ImageView.ScaleType.CENTER
      },22,22,start=11)
      fun mark(animate:Boolean) {
        val on=id in picked
        item.isSelected=on
        item.contentDescription=listOf(id,summaryText,if(on)t("已选","Selected") else t("未选","Not selected"))
          .filter{it.isNotBlank()}.joinToString(" · ")
        text.setTextColor(if(on)blue else ink)
        indicator.background=if(on)fill(blue,Corners.PILL) else fill(Color.TRANSPARENT,Corners.PILL,strong)
        indicator.setImageDrawable(if(on)VoiceIcon("check",px(15),onBlue) else null)
        if(animate && ValueAnimator.areAnimatorsEnabled()){
          indicator.animate().cancel()
          indicator.scaleX=.78f
          indicator.scaleY=.78f
          indicator.animate().scaleX(1f).scaleY(1f).setDuration(165).start()
        }
      }
      mark(false)
      item.setOnLongClickListener {
        val expand=text.maxLines==1 && (text.layout?.getEllipsisCount(0) ?: 0)>0
        if(!expand && text.maxLines==1) return@setOnLongClickListener false
        text.setSingleLine(!expand)
        text.ellipsize=if(expand)null else TextUtils.TruncateAt.MIDDLE
        true
      }
      item.setKivioClickListener {
        if(!picked.add(id))picked.remove(id)
        if(onlyPicked)render() else {mark(true);counts(visible)}
      }
    }
    if(visible.size>limit) rows.put(label(t("显示更多","Show more"),15,blue,true).apply {
      gravity=Gravity.CENTER
      setKivioClickListener{limit+=40;render()}
    },48)
  }
}
