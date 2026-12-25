package app.kivio.agent

import android.content.Context

/** Both displays use the same checks, recipient selection and single-send
 * policy. Only the owner of a display is allowed to supply its fresh tree. */
internal object ContactDelivery {
  fun start(context:Context,key:PhoneHost.TaskTurn?,draft:MessageRequest):ContactTransfer {
    val host=PhoneHost.get(context)
    val request=if(host.approvalLevel()=="always" && draft.check==null)draft.copy(check=MessageCheck()) else draft
    return ContactTransfer(request,NameSounds::romanize).apply{
      previous={list->host.previousFriend(key,draft,list.map{FriendChoice(it.name,it.description)})}
    }
  }

  // A consumed send command is never a delivery receipt. The system can
  // lose a successful callback, or reject the last guard before the tap.
  fun status(session:ContactTransfer?):String?=when{
    session==null || !session.sent || session.verifiedSend->null
    session.receipt.blocked->"failed"
    else->"unverified"
  }

  fun outcome(session:ContactTransfer?,reason:String,english:Boolean):String{
    if(session==null || session.verifiedSend)return reason
    return if(session.sent) {
      val name=session.draft.channel.title(english)
      when{
        session.receipt.blocked->if(english)"$name showed a send failure. I didn't resend."
          else "$name 显示发送失败，未重复发送。"
        session.receipt.cleared && session.receipt.compared->
          if(english)"The field cleared, but I couldn't verify a new outgoing bubble in $name. I didn't resend."
          else "$name 输入框已清空。前后画面不足以确认新增消息，请在原对话中查看。没有重复发送。"
        session.receipt.cleared->if(english)"The field cleared, but I couldn't verify a new message in $name. I didn't resend."
          else "$name 输入框已清空，未能取得可比对的消息画面。请在原对话中查看，没有重复发送。"
        else->if(english)"I couldn't verify the send in $name. Check the conversation before retrying."
          else "已尝试发送，未核实结果。请先查看$name，避免重复发送。"
      }
    } else reason+if(english)" · Nothing sent" else " · 未发送"
  }

  fun review(context:Context,ticket:String,key:PhoneHost.TaskTurn,session:ContactTransfer,
             english:Boolean,profile:String,active:()->Boolean,stop:(String)->Unit,resume:()->Unit){
    val host=PhoneHost.get(context)
    fun valid()=active() && session.reviewing && host.ownsMessage(key)
    fun expired(){if(active() && session.reviewing)stop(if(english)"Check expired" else "已超时")}
    session.refresh?.let{issue->
      val noAction=session.resultReader.unboundPerson &&
        (issue==ContactRefresh.BLANK || issue==ContactRefresh.UNREADABLE)
      val title=if(noAction)session.resultReader.explanation(english) else issue.title(session.requestedName,english)
      val button=if(english)"Read the current list again" else "重新读取当前列表"
      val reason=if(!noAction && (issue==ContactRefresh.UNREADABLE || issue==ContactRefresh.BLANK))
        session.resultReader.explanation(english) else ""
      val note=listOf(reason,if(english)"Draft saved. Reread or enter another saved name."
        else "消息已保留，未发送。可重读或更正备注名。").filter{it.isNotBlank()}.joinToString(" ")
      ReviewHub.offer(context,ReviewSpec(ticket,key.chatId,title,session.draft.content,
        listOf(FriendChoice(button,"")),contact=true,contactProfile=profile,messageApp=session.draft.channel,recheck=true,
        recipient=session.requestedName,onScreen=session.draft.surface=="visible",explanation=note,
        onStale=::expired,valid=::valid){index,words->
        if(index==ReviewSpec.DECLINE)stop(if(english)"Cancelled" else "已取消")
        else if(if(words!=null)session.correct(words) else index==0 && session.retryResults())resume()
        else return@ReviewSpec false
        true
      })
      return
    }
    session.confirmingTitle?.let{title->
      ReviewHub.offer(context,ReviewSpec(ticket,key.chatId,
        if(english)"Send to “$title”?" else "发给「$title」吗？",session.draft.content,
        listOf(FriendChoice(title,"")),contact=true,contactProfile=profile,messageApp=session.draft.channel,
        recipient=title,onScreen=session.draft.surface=="visible",
        explanation=if(english)"Opened the conversation. Check the actual chat title and message."
          else "已打开单聊，请核对实际聊天标题和消息原文。",
        onStale=::expired,valid=::valid){index,words->
        if(index==ReviewSpec.DECLINE)stop(if(english)"Cancelled" else "已取消")
        else if(session.confirmDestination(index,words))resume() else return@ReviewSpec false
        true
      })
      return
    }
    if(session.checkingAgain){
      val target=session.selectedRow?.let{listOf(it.name,it.description).filter(String::isNotBlank).joinToString(" · ")}.orEmpty()
      val options=buildList{
        add(FriendChoice(if(english)"Check this conversation again" else "重新核对当前聊天",target))
        if(session.canReturn)add(FriendChoice(if(english)"Choose another contact" else "返回重新选择联系人",""))
      }
      ReviewHub.offer(context,ReviewSpec(ticket,key.chatId,
        if(english)"Who is in this conversation?" else "当前聊天对象仍不明确",session.draft.content,options,
        contact=true,contactProfile=profile,messageApp=session.draft.channel,recipient=session.name,recheck=true,
        onScreen=session.draft.surface=="visible",onStale=::expired,valid=::valid,
        explanation=if(english)"Your draft is saved. Recheck or choose a different contact." else
          if(session.canReturn)"已保留原文。可重新核对、返回重选，或输入新的备注名查找。" else "已保留原文，可重新核对。"
      ){index,words->
        if(index==ReviewSpec.DECLINE)stop(if(english)"Cancelled" else "已取消")
        else if(session.reconsider(index,words))resume() else return@ReviewSpec false
        true
      })
      return
    }
    val match=session.draft.check?.spelling
    val selected=session.spellingFor
    if(selected!=null && match!=null){
      val name=listOf(selected.name,selected.description).filter(String::isNotBlank).joinToString(" · ")
      val title=if(english)"Which text should I send to $name?" else "给「$name」发送哪种写法？"
      ReviewHub.offer(context,ReviewSpec(ticket,key.chatId,title,"",
        listOf(FriendChoice(match.known,match.alternate),FriendChoice(match.heard,session.draft.content)),
        spelling=true,messageApp=session.draft.channel,recipient=selected.name,onScreen=session.draft.surface=="visible",
        onStale=::expired,valid=::valid){index,words->
        if(index==ReviewSpec.DECLINE)stop(if(english)"Cancelled" else "已取消")
        else if(session.spell(index,words))resume() else return@ReviewSpec false
        true
      })
      return
    }
    val choices=session.candidates
    val title=when{
      session.ambiguous->if(english)"Several matches. What’s their exact name in ${session.draft.channel.title(true)}?" else "有多位好友无法区分，能补充完整备注名吗？"
      choices.isEmpty() && session.unreadable->if(english)"I couldn’t read the contact names in this list." else "看到了联系人列表，但没能读清姓名。可以补充完整备注名。"
      choices.isEmpty()->if(english)"No match for ${session.requestedName}. Try their saved name." else "没找到「${session.requestedName}」，换个备注名查找"
      session.reselecting->if(english)"Choose a contact from these results" else "请从当前结果重新选择联系人"
      choices.size==1 && choices.first().name==session.requestedName->
        if(english)"Found in ${session.draft.channel.title(true)}" else "已在${session.draft.app}找到好友"
      choices.size==1->if(english)"Closest match for ${session.requestedName}" else "找到一位与「${session.requestedName}」相近的好友"
      else->if(english)"Which ${session.draft.channel.title(true)} friend?" else "要发给哪位${session.draft.app}好友？"
    }
    val friends=choices.map{FriendChoice(it.name,it.description)}
    val previous=if(session.incomplete)null else session.rememberedRow(choices)
    ReviewHub.offer(context,ReviewSpec(ticket,key.chatId,title,
      session.draft.content,friends,previous=previous?:-1,
      explanation=when{
        choices.any{it.visual}->if(english)"Names read from the screen. Check the name and group before choosing." else "姓名来自画面识别，请核对姓名和分组。"
        session.unreadable->if(english)"Some rows could not be verified." else "有些联系人未能核实，请核对可见的候选。"
        session.refreshed->if(english)"Results changed. Please choose again." else "好友列表已更新，请重新选择。"
        session.draft.detail.isNotBlank() && choices.isNotEmpty() && choices.none{it.description==session.draft.detail}->
          if(english)"No visible label matched “${session.draft.detail}”." else "搜索结果里没有匹配「${session.draft.detail}」的备注。"
        previous==-1 && choices.size==1->if(english)"The contact details differ from your last selection." else "这次找到的联系人信息和上次选择的不一致。"
        choices.isNotEmpty() && session.draft.check?.edited==true && !session.needsSpelling->
          if(english)"Check the proposed wording before sending." else "请核对整理后的消息内容。"
        else->""
      },
      onStale=::expired,chooseOnly=session.needsSpelling,reselect=session.reselecting,
      contact=true,contactProfile=profile,messageApp=session.draft.channel,onScreen=session.draft.surface=="visible",recipient=session.requestedName,
      valid=::valid
    ){index,words->
      if(index==ReviewSpec.DECLINE)stop(if(english)"Cancelled" else "已取消")
      else if(if(words!=null)session.correct(words) else session.select(index))resume()
      else return@ReviewSpec false
      true
    })
  }

  fun enact(seen:ContactTransfer.Page,decision:ContactTransfer.Command,
            allowed:()->Boolean,read:()->ContactWindow?):Boolean{
    return enactWithTap(seen,decision,allowed,read){false}
  }
  fun enactWithTap(seen:ContactTransfer.Page,decision:ContactTransfer.Command,
                   allowed:()->Boolean,read:()->ContactWindow?,open:(ContactArea)->Boolean):Boolean{
    // A button can survive a change of conversation. Require the same window,
    // contact and editor during the second pass immediately before dispatch.
    if(!allowed())return false
    val fresh=runCatching{read()}.getOrNull()?:return false
    if(fresh.page!=seen || !allowed())return false
    return runCatching{
      val area=fresh.contactArea(decision)
      if(area!=null)open(area) else fresh.enact(decision,allowed)
    }.getOrDefault(false)
  }

  fun record(events:RunTrace,job:ContactTransfer.Job,draft:MessageRequest,searchEvent:String="find_contact"){
    when(job){
      ContactTransfer.Job.RETURN,ContactTransfer.Job.INSPECT,ContactTransfer.Job.BACK->events.add("navigate",target=draft.app)
      ContactTransfer.Job.DIRECTORY,ContactTransfer.Job.SEARCH->events.checking("navigate",draft.app)
      ContactTransfer.Job.QUERY->{
        events.verified("navigate",draft.app)
        events.add(searchEvent,target=draft.app)
      }
      ContactTransfer.Job.CHAT,ContactTransfer.Job.CONTACT->events.checking("open_chat",draft.app)
      ContactTransfer.Job.WRITE->{
        events.verified("open_chat",draft.app)
        events.checking("compose_text",draft.app)
      }
      ContactTransfer.Job.SEND->{
        events.verified("compose_text",draft.app)
        events.add("submit_text","sent",target=draft.app)
      }
      else->Unit
    }
  }

  fun stage(job:ContactTransfer.Job,english:Boolean,draft:MessageRequest)=when(job){
    ContactTransfer.Job.INSPECT->if(english)"Checking more information" else "正在查看补充信息"
    ContactTransfer.Job.BACK->if(english)"Returning to the original conversation" else "正在返回原会话"
    ContactTransfer.Job.RETURN->if(english)"Checking friend list" else "返回好友列表"
    ContactTransfer.Job.DIRECTORY->if(english)"Looking for search on another tab" else "换个页签查找搜索入口"
    ContactTransfer.Job.SEARCH->if(english)"Opening search" else "正在打开搜索框"
    ContactTransfer.Job.QUERY->if(english)"Finding contact" else "在${draft.app}中查找好友"
    ContactTransfer.Job.WRITE->if(english)"Checking text" else "核对消息原文"
    ContactTransfer.Job.SEND->if(english)"Checking sent message" else "核对发送结果"
    else->if(english)"Checking conversation" else "核对聊天对象"
  }

  fun receipt(context:Context,key:PhoneHost.TaskTurn?,session:ContactTransfer,english:Boolean):String{
    session.verifiedContact?.let{PhoneHost.get(context).rememberChoice(key,session.draft.copy(recipient=session.requestedName),FriendChoice(it.name,it.description))}
    return if(english)"${session.draft.channel.title(true)} · "+session.name+"\nNew outgoing message verified in the conversation."
      else "${session.draft.app} · "+session.name+"\n已在对话中核对新发出的消息。"
  }
}
