import test from 'node:test'
import assert from 'node:assert/strict'
import {appleChatAccess,appleEfforts,extractEfforts,initialApplePrefs,restoreApplePrefs,upsertThread} from './applePreferences'
import {appleDirectory} from './appleDirectory'
import {selectedReply,assistantPolicy} from './appleAssistant'
import {emptyBook,builtins,blankSkill} from './phoneSkills'
import {appleSpeechOrigin, type AppleTurn} from './appleTurn'
const profile={enabled:'yes',base:'https://example.org/v1',model:'gpt-6.1-terra',support:'rust'} as const
test('iOS dictation helps resolve ambiguous places without supplying a lookup order', () => {
  const question='带我到芝盟路'
  for(const online of [true,false]) for(const plan of [true,false]){
    const build=(spoken?:'voice'|'mixed')=>assistantPolicy('plan',true,emptyBook('phone'),
      undefined,undefined,online,'本机私有线索',plan,[],{messages:true,reminders:true},question,spoken).system
    const voice=build('voice')
    assert.match(voice,/本次请求来自听写/)
    assert.match(voice,/同音异字/)
    assert.match(build('mixed'),/末段来自听写/)
    assert.doesNotMatch(build(),/来自听写/)
    assert.doesNotMatch(voice,/芝盟路|必须.*拼音/)
    assert.ok(Buffer.byteLength(voice)<=(online?8100:4100))
    if(plan)assert.doesNotMatch(voice,/本机私有线索/)
  }
  const mark={route:'chat-A',kind:'voice'} as const
  assert.equal(appleSpeechOrigin(mark,'chat-A',question,question),'voice')
  assert.equal(appleSpeechOrigin(mark,'chat-B',question,question),undefined)
  assert.equal(appleSpeechOrigin(mark,'chat-A','去之萌街',question),undefined)
  assert.equal(appleSpeechOrigin(undefined,'chat-A',question,question),undefined)
})
test('long notes keep the matching middle entry and recent correction in order, outside the selector', () => {
  const filler = Array.from({length: 320}, (_, i) => '🍵 资料归档 ' + i + ' 木工小组').join('\n')
  const memory = [filler, '河湾工作室取件处是西门', filler, '更正，河湾工作室取件改到北门', '另一个偏好是绿茶'].join('\n')
  for (const online of [true, false]) {
    const policy = (planning: boolean) => assistantPolicy('plan', true, emptyBook('phone'),
      undefined, undefined, online, memory, planning, [], {}, '河湾工作室从哪里取件？')
    const answer = policy(false)
    assert.equal(answer.excerpt, true)
    assert.ok(Buffer.byteLength(answer.system) <= (online ? 8100 : 4100))
    assert.match(answer.system, /取件处是西门[\s\S]+改到北门[\s\S]+绿茶/)
    assert.doesNotMatch(policy(true).system, /工作室|绿茶/)
  }
})
test('a long single-line memory keeps its end, without splitting emoji or overrunning native limits', () => {
  for (const online of [true, false]) {
    const text = '会议记录' + '📆'.repeat(5500) + '改到周三'
    const {system} = assistantPolicy('plan', true, emptyBook('phone'), undefined, undefined, online, text)
    assert.match(system, /会议记录[\s\S]+改到周三/)
    assert.equal(Buffer.from(system).toString(), system)
    assert.ok(Buffer.byteLength(system) <= (online ? 8100 : 4100))
  }
})
test('oversized notebook paragraphs keep matched facts from the middle and a later correction', () => {
  const filler = '🍵其他小组的活动记录。'.repeat(152)
  for (const online of [true, false]) {
    for (const join of ['', '\n']) {
      const memory = ['记录开头' + filler, '栖霞仓库的取件编号是 K78。', filler + '最新变更为周五取件'].join(join)
      const answer = assistantPolicy('plan', true, emptyBook('phone'), undefined, undefined,
        online, memory, false, [], {}, '栖霞仓库的取件编号是什么？')
      assert.ok(answer.excerpt)
      assert.ok(Buffer.byteLength(answer.system) <= (online ? 8100 : 4100))
      assert.equal(Buffer.from(answer.system).toString(), answer.system)
      assert.match(answer.system, /栖霞仓库的取件编号是 K78。[\s\S]+最新变更为周五取件/)
      if (!join) assert.match(answer.system, /记录开头/)
    }
  }
})
test('iOS honors explicit capability overrides before matching the desktop catalogue',()=>{
 assert.deepEqual(appleEfforts(profile).values,['low','medium','high','xhigh','max'])
 const levels=extractEfforts(JSON.stringify({models:['m','off'],efforts:{m:{values:['high','MAX','ULTRA','bad name','default'],nested:true,default:'MAX'},off:{values:[]},other:{values:['max']}}}))
 assert.equal(levels.has('other'),false)
 assert.deepEqual(appleEfforts({...profile,levels:levels.get('m')}),{values:['high','MAX','ULTRA'],nested:true,default:'MAX'})
 assert.deepEqual(appleEfforts({...profile,levels:levels.get('off')}).values,[])
 assert.deepEqual(appleEfforts({...profile,enabled:'no'}).values,[])
 assert.deepEqual(appleEfforts({...profile,model:'no-such-model'}).values,[])
})
test('long imported roles, memories and emoji stay within the system budget without borrowing another Bot’s memory',()=>{
 for(const online of [true,false]){
   const book=emptyBook('a')
   const plain=assistantPolicy('plan',true,book,undefined,undefined,online,'全局📖'.repeat(10000))
   const bot={name:'晨报',id:'bot',role:'🪷'.repeat(6500),memory:'专属'.repeat(6000),items:'任务',paused:false}
   const personal=assistantPolicy('plan',true,book,bot,undefined,online,'手机独立记忆')
   for(const result of [plain,personal]){
     assert.equal(result.excerpt,true)
     assert.ok(Buffer.byteLength(result.system)<=(online?8100:4100))
     assert.equal(Buffer.from(result.system).toString(),result.system)
   }
   assert.match(plain.system,/全局/)
   assert.match(personal.system,/专属/)
   assert.doesNotMatch(personal.system,/手机独立记忆/)
 }
})
test('iOS sends only enabled descriptions until the model chooses a private skill',()=>{
 const privateSkill={...blankSkill(),name:'校对',instructions:'PRIVATE_STEPS',brief:'确认中英文术语'}
 const book={...emptyBook('p1'),disabled:['compare'],custom:[privateSkill]}
 const {system,choices}=assistantPolicy('plan',true,book)
 assert.ok(choices.some(it=>it===privateSkill))
 assert.ok(choices.length>=builtins.length)
 assert.ok(!choices.some(it=>it.id==='compare'))
 assert.doesNotMatch(system,/PRIVATE_STEPS/)
 assert.match(system,/确认中英文术语/)
 assert.match(assistantPolicy('plan',true,book,undefined,privateSkill).system,/PRIVATE_STEPS/)
 assert.ok(Buffer.byteLength(system)<=8192)
 const answer={text:'hello',actions:[],skill:privateSkill.id}
 const actual=selectedReply(JSON.stringify(answer),'plan',true,choices)
 assert.equal(actual.skill,privateSkill)
 assert.deepEqual(actual.reply,{text:'hello',actions:[]})
 assert.equal(selectedReply(JSON.stringify({...answer,skill:'compare'}),'plan',true,choices).skill,undefined)
 assert.equal(selectedReply(JSON.stringify({...answer,actions:[{kind:'shell'}]}),'plan',true,choices).reply,undefined)
})
test('iOS keeps accepted event identities and original titles when restoring a thread',()=>{
 const action={kind:'event' as const,title:'QA',location:'London',start:123,end:234}
 const t:AppleTurn={id:1,question:'First',reply:{text:'Calendar',actions:[action]},applied:[action],scope:'qa',marked:[1]}
 const first=upsertThread([],'a','',[t])
 const next=upsertThread(first,'a','',[t,{...t,id:2,question:'Second'}])
 const list=restoreApplePrefs(JSON.stringify({...initialApplePrefs(),threads:next}))
 assert.equal(list.threads.length,1)
 assert.equal(list.threads[0].title,'First')
 const item=list.threads[0].turns[0]
 assert.ok(item.applied.includes(item.reply.actions[0]))
 assert.deepEqual(item.marked,[1])
 assert.throws(()=>restoreApplePrefs('{"threads":10}'))
})

test('iOS keeps earlier Bot conversations searchable and read-only without reusing their role or skill book', () => {
  const previous = JSON.stringify(['model', 'old'])
  const main = JSON.stringify(['model', ''])
  const turn: AppleTurn = { id: 1, question: 'Question', scope: previous,
    reply: { text: 'Previous answer', actions: [] }, applied: [] }
  const restored = restoreApplePrefs(JSON.stringify({
    ...initialApplePrefs(), memory: 'phone note',
    bots: { old: { id: 'old', name: 'Archive', role: 'PRIVATE', memory: 'hidden', items: '', paused: false } },
    books: { [previous]: emptyBook(previous), [main]: emptyBook(main) },
    threads: [{ id: 'legacy', title: 'Earlier chat', bot: 'old', folder: 'project', turns: [turn] }],
  }))
  const old = restored.threads[0]
  assert.equal(appleDirectory(restored, 'recent', 'Archive', new Set()).rows.length, 1)
  assert.equal(old.turns[0].reply.text, 'Previous answer')
  assert.deepEqual(appleChatAccess('model', old), { scope: main, readonly: true })
  assert.equal(upsertThread(restored.threads, old.id, '', [turn]), restored.threads)
  assert.equal(upsertThread(restored.threads, 'new', old.bot, [turn]), restored.threads)
  const access = appleChatAccess('model')
  const ordinary = upsertThread(restored.threads, 'new', '', [{ ...turn, scope: access.scope }])
  assert.deepEqual(appleChatAccess('model', ordinary[0]), { scope: main, readonly: false })
  assert.equal(ordinary[1], old)
  assert.equal(old.folder, 'project')
  assert.equal(restored.books[previous].scope, previous)
  const policy = assistantPolicy('plan', true, restored.books[access.scope], undefined, undefined, true, restored.memory)
  assert.match(policy.system, /phone note/)
  assert.doesNotMatch(policy.system, /PRIVATE|hidden/)
})
