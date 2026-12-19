import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {VoicePipeline} from './voice-pipeline.mjs';
import {savedInput, wantsLoopback, MeetingInput} from './meeting-input.mjs';

function run(answer) {
  const heard = [], answers = [], warnings = [], cancelled = [];
  const pipeline = new VoicePipeline({
    api:{transcribe:async ({bytes})=>({text:bytes}), answer, cancel:id=>cancelled.push(id)},
    transcript:text=>heard.push(text), answer:data=>answers.push(data.answer),
    context:()=>({slide:'Тест'}),status:()=>{},error:assert.fail,warn:text=>warnings.push(text),
  });
  return {pipeline,heard,answers,warnings,cancelled};
}

test('Второй вопрос виден до ответа на первый, контекст сохраняется',async()=>{
  const first = Promise.withResolvers();
  const calls = [];
  const {pipeline,heard,answers} = run(async data=>{
    calls.push(data);
    if (calls.length === 1) await first.promise;
    return {answer:data.text,isQuestion:true};
  });
  pipeline.push('Что проверяли');
  pipeline.push('А почему');
  await tick();
  assert.deepEqual(heard,['Что проверяли','А почему']);
  assert.equal(calls.length,1);
  first.resolve();
  await tick();
  assert.deepEqual(answers,heard);
  assert.equal(calls[1].previous,heard[0]);
  assert.equal(calls[1].slide,'Тест');
});

test('Можно запросить ответ даже после фильтрации реплики',async()=>{
  const {pipeline,answers,warnings} = run(async ({mode})=>({isQuestion:mode==='question',answer:'Ответ'}));
  pipeline.push('поясните');
  await tick();
  assert.equal(warnings.length,1);
  pipeline.force();
  await tick();
  assert.deepEqual(answers,['Ответ']);
});

test('Остановка отменяет запрос и игнорирует запоздалый результат',async()=>{
  const pending = Promise.withResolvers();
  const {pipeline,answers,cancelled} = run(()=>pending.promise);
  pipeline.push('почему');
  await tick();
  pipeline.stop();
  pending.resolve({answer:'лишний ответ',isQuestion:true});
  await tick();
  assert.equal(cancelled.length,1);
  assert.deepEqual(answers,[]);
});

test('Старое значение по умолчанию заменяется автовыбором, явный выбор сохраняется',()=>{
  assert.equal(savedInput(), 'auto');
  assert.equal(savedInput({source:'mic:'}),'auto');
  assert.equal(savedInput({source:'system'}),'auto');
  assert.equal(savedInput({source:'mic:abc'}),'mic:abc');
  assert.equal(savedInput({source:'system',autoAvailable:true}),'system');
  assert.equal(wantsLoopback('auto',false),false);
  assert.equal(wantsLoopback('auto',true),true);
});

test('Режим только системного звука не подключает микрофон при ошибке',async()=>{
  const tried = [];
  const input = new MeetingInput({source:'system',supported:true});
  input.connect = async system=>{ tried.push(system); throw new Error('test'); };
  await assert.rejects(input.start(),/test/);
  assert.deepEqual(tried,[true]);
});

test('Слайд фиксируется при получении аудио, сохраняется в очереди и при повторном запросе',async()=>{
  const wait = Promise.withResolvers();
  const calls = [], contexts = [];
  const {pipeline} = run(async data=>{
    calls.push(data);
    if (calls.length === 1) await wait.promise;
    return {isQuestion:true,answer:'Готово'};
  });
  const active = {slide:'Первый'};
  pipeline.context = ()=>active;
  pipeline.transcript = (_,context)=>contexts.push(context);
  pipeline.push('Что проверяли?');
  active.slide = 'Второй';
  pipeline.push('А почему?');
  active.slide = 'Третий';
  await tick();
  assert.deepEqual(contexts.map(c=>c.slide),['Первый','Второй']);
  assert.equal(calls.length,1);
  wait.resolve();
  await tick();
  pipeline.force();
  await tick();
  assert.deepEqual(calls.map(c=>c.slide),['Первый','Второй','Второй']);
  assert.equal(calls[2].mode,'question');
});

test('Исправление удаляет только запрос по ссылке на контекст, даже на том же слайде',async()=>{
  const wait = Promise.withResolvers();
  const contexts = [], calls = [];
  const {pipeline,answers,cancelled} = run(async data=>{
    calls.push(data);
    if (calls.length === 1) await wait.promise;
    return {isQuestion:true,answer:data.text};
  });
  pipeline.transcript = (_,context)=>contexts.push(context);
  pipeline.push('А');
  pipeline.push('Б');
  pipeline.push('В');
  await tick();
  pipeline.discard(contexts[1]);
  assert.equal(cancelled.length,0);
  pipeline.discard(contexts[0]);
  assert.deepEqual(cancelled,[calls[0].requestId]);
  wait.resolve();
  await tick();
  assert.deepEqual(calls.map(c=>c.text),['А','В']);
  assert.deepEqual(answers,['В']);
});

test('При переполнении очереди единственная автоматическая реплика объединяется с входящей',async()=>{
  const wait = Promise.withResolvers();
  const {pipeline,answers} = run(async data=>{
    if (data.text === 'Первый') await wait.promise;
    return {isQuestion:true,answer:data.text};
  });
  pipeline.push('Первый');
  pipeline.push('Почему');
  pipeline.push('Ручной 1',true);
  pipeline.push('Ручной 2',true);
  pipeline.push('так?');
  await tick();
  wait.resolve();
  await tick();
  assert.deepEqual(answers,['Первый','Ручной 2','Ручной 1','Почему так?']);
});
