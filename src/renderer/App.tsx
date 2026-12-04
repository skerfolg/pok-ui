import {clearDetailReads,seedCalculationDisplays,warmDetails} from './state/native-detail-cache';
import type {WorkspaceLocation} from './state/workspace-location';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare, Shield, Gem, Network, SlidersHorizontal, Settings2, Plus, MoreHorizontal, Undo2, Redo2, GitCompare, Calculator, Pin, FolderOpen, X } from 'lucide-react';
import type { DataBundleInfo } from '../shared/game-data';
import type { PobRuntimeInfo } from '../shared/pob-runtime';
import { hashBuildXml,preserveWorkspaceEvidence } from '../shared/calculation-context';
import {catalogAccess} from '../shared/catalog-access';
import type { AgentEvent, AgentQuestionRequest, ChatImage, BuildDocument,Calculation, BuildEdit, Chat, ConnectionInfo, Message, View } from '../shared/contracts';
import { createBuildDocument, createChat } from '../shared/state';
import { createBlankXml, parseBuild,unsupportedTreeVersions } from '../shared/pob-document';
import { useWorkspace } from './state/useWorkspace';
import { api, isDesktop } from './services/api';
import { StatsRail } from './components/StatsRail';
import { EquipmentView } from './features/EquipmentView';
import { SkillsView } from './features/SkillsView';
import { ConfigView } from './features/ConfigView';
import { TreeView } from './features/TreeView';
import { ChatView } from './features/ChatView';
import { SettingsView } from './features/SettingsView';
import { WindowTitleBar } from './components/WindowTitleBar';
import { NotesView } from './features/NotesView';
import { BuildsView } from './features/BuildsView';
import { CompareView } from './features/CompareView';
import {CalcsView} from './features/CalcsView';
import {PartyView} from './features/PartyView';
import {WorkspaceCharacter} from './components/WorkspaceCharacter';
import {BuildExchangeView} from './features/BuildExchangeView';
import {LoadoutsView} from './features/LoadoutsView';
import { usePobInspection } from './state/usePobInspection';
import {useTreeSetEdits} from './state/useTreeSetEdits';
import './design/window-chrome.css';
const navigation = [{id:'equipment',label:'장비',icon:Shield},{id:'skills',label:'스킬',icon:Gem},{id:'tree',label:'패시브',icon:Network},{id:'config',label:'전투 조건',icon:SlidersHorizontal},{id:'calculations',label:'계산',icon:Calculator},{id:'compare',label:'비교',icon:GitCompare},{id:'party',label:'파티',icon:Shield},{id:'notes',label:'노트',icon:MessageSquare}] as const;
interface Proposal { chatId?:string; changes?: string[]; proposalId: string; buildId: string; baseRevision: number; xml: string; summary: string }
export function App() {
  const workspace = useWorkspace(); const { state, loaded, update, changeBuild, applyEdit, undo, redo, applyExpected, saveStatus, error, setError, flush } = workspace;
  const [view, setView] = useState<View>('equipment'); const [connection, setConnection] = useState<ConnectionInfo>({ connected: false }); const [notice, setNotice] = useState('');
  const [workspaceLocation,setLocation]=useState<WorkspaceLocation>();
  const navigate=(target:WorkspaceLocation)=>{setLocation(target);setView(target.view);};
  const [startupReady,setStartupReady]=useState(false);
  const [autoStatus,setAutoStatus]=useState('');
  const [autoRetry,setAutoRetry]=useState(0);
  const [rename, setRename] = useState<{ id: string; title: string }>(); const [deleted, setDeleted] = useState<Chat>();
  const [running, setRunning] = useState<string>(); const [liveText, setLiveText] = useState(''); const [agentStatus, setAgentStatus] = useState(''); const [approvals, setApprovals] = useState<AgentEvent[]>([]); const [proposal, setProposal] = useState<Proposal>();
  const activeTurn = useRef<{ chatId: string; messageId: string; text: string; startedAt:string; firstTokenAt?:string } | undefined>(undefined);
  const [questions,setQuestions]=useState<AgentQuestionRequest[]>([]);
  const [queuedAnswer,setQueuedAnswer]=useState<{chatId:string;text:string}>();
  useEffect(()=>{
    if(!queuedAnswer||running||activeTurn.current)return;
    setQueuedAnswer(undefined);
    void send(queuedAnswer.text,[],queuedAnswer.chatId);
  });
  useEffect(()=>{
    let alive=true,version=0;
    const stop=api.onPokConnection(info=>{version++;if(alive)setConnection(info);});
    const requestedVersion=version;
    void api.getPokConnection().then(info=>{if(alive&&version===requestedVersion)setConnection(info);})
      .catch(error=>{if(alive&&version===requestedVersion)setConnection({connected:false,error:String(error)});});
    return()=>{alive=false;stop();};
  },[]);
  const runtimeVersion=useRef(0);
  const liveRuntimeId=useRef<string|undefined>(undefined);
  const [dataInfo,setDataInfo]=useState<DataBundleInfo>({status:'missing',error:'게임 데이터 확인 중…'});
  const [pobInfo,setPobInfo]=useState<PobRuntimeInfo>({status:'missing',error:'PoB 런타임 확인 중…'});
  useEffect(()=>{let timer:ReturnType<typeof setTimeout>|undefined;const stop=api.onPobRuntimeInvalidated(()=>{runtimeVersion.current++;clearDetailReads();liveRuntimeId.current=undefined;setPobInfo({status:'corrupt',error:'PoB 출처 변경 확인 중…'});setDataInfo({status:'corrupt',error:'PoB 출처 변경 확인 중…'});clearTimeout(timer);timer=setTimeout(()=>void refreshRuntime(),300);});void refreshRuntime();return()=>{runtimeVersion.current++;clearTimeout(timer);stop();};},[]);
  const [xmlSha256,setXmlSha256]=useState<string>();

  const build = state.builds.find(b => b.id === state.activeBuildId) ?? state.builds[0];
  useEffect(()=>{if(loaded&&!proposal&&state.pendingProposals?.length)setProposal(state.pendingProposals.at(-1));},[loaded,proposal,state.pendingProposals]);
  useEffect(()=>setLocation(undefined),[build?.id,build?.revision]);
  const chat = state.chats.find(c => c.id === state.activeChatId);
  const inspection=usePobInspection(build,pobInfo.status==='ready'?pobInfo.runtimeId:undefined);
  const parsedResult = useMemo(() => { try { return { parsed: build ? parseBuild(build.xml) : undefined, error: '' }; } catch (e) { return { parsed: undefined, error: String(e) }; } }, [build?.xml]);
  const rawParsed=parsedResult.parsed;
  const parsed=rawParsed&&inspection.data?{...rawParsed,level:inspection.data.character.level,levelAuto:inspection.data.character.levelAuto,className:inspection.data.character.className,ascendancy:inspection.data.character.ascendancy==='None'?'':inspection.data.character.ascendancy}:rawParsed;
  const activeTree=parsed?.trees.find(tree=>tree.active)??parsed?.trees[0];
  const unsupportedTrees=useMemo(()=>build&&rawParsed&&pobInfo.supportedTreeVersions?unsupportedTreeVersions(build.xml,pobInfo.supportedTreeVersions):[],[build?.xml,rawParsed,pobInfo.supportedTreeVersions]);
  const catalogState=unsupportedTrees.length?{enabled:false,reason:`현재 고정 PoB에 미지원 트리 ${unsupportedTrees.map(tree=>`${tree.id}:${tree.version}`).join(', ')}가 있습니다. 비활성 트리도 로드 대상이며 원문은 보존됩니다.`}:catalogAccess(dataInfo,pobInfo,activeTree?.version),catalogEnabled=catalogState.enabled;
  useEffect(()=>{let alive=true;setXmlSha256(undefined);if(build)void hashBuildXml(build.xml).then(hash=>{if(alive)setXmlSha256(hash);});return()=>{alive=false;};},[build?.id,build?.xml]);
  const calculationBundleId=pobInfo.status==='ready'?pobInfo.runtimeId:undefined;liveRuntimeId.current=calculationBundleId;
  useEffect(()=>{if(!build||!calculationBundleId||!xmlSha256||build.calculation?.revision!==build.revision||build.calculation.provenance?.xmlSha256!==xmlSha256||build.calculation.provenance.bundleId!==calculationBundleId)return;seedCalculationDisplays(build,calculationBundleId,xmlSha256);let alive=true;const timer=setTimeout(()=>{void warmDetails(build,calculationBundleId,()=>alive).catch(()=>{});},100);return()=>{alive=false;clearTimeout(timer);};},[build?.id,build?.revision,build?.xml,build?.calculation,calculationBundleId,xmlSha256]);
  const treeSetEdits=useTreeSetEdits(build,calculationBundleId,applyExpected,setError);
  const canCalculate=pobInfo.status==='ready'&&!unsupportedTrees.length&&Boolean(activeTree?.version&&pobInfo.supportedTreeVersions?.includes(activeTree.version));
  const showStats = Boolean(build && parsed && ['equipment', 'skills', 'tree', 'config','party','loadouts','notes','exchange'].includes(view));
  useEffect(() => { document.documentElement.dataset.theme = state.settings.theme; document.documentElement.dataset.density = state.settings.density; }, [state.settings.theme, state.settings.density]);
  useEffect(() => api.onAgentEvent(event => {
    const current = activeTurn.current;
    if(event.type==='question'){
      const question=event.details as AgentQuestionRequest;
      if(question?.requestId&&Array.isArray(question.questions))setQuestions(list=>[...list.filter(q=>q.requestId!==question.requestId),question]);
      return;
    }
    if(event.type==='status'&&event.requestId&&(event.details as {questionResolved?:boolean}|undefined)?.questionResolved){setQuestions(list=>list.filter(q=>q.requestId!==event.requestId));return;}
    if (event.type === 'status' && event.requestId && (event.details as { approvalResolved?: boolean } | undefined)?.approvalResolved) { setApprovals(list => list.filter(a => a.requestId !== event.requestId)); return; }
    if (event.type === 'approval') { setApprovals(list => [...list.filter(a => a.requestId !== event.requestId), event]); return; }
    if (event.type === 'build-proposal') { setProposal({...event.details as Proposal,chatId:event.chatId}); return; }
    if(event.type==='error'||event.finishReason==='cancelled'||event.finishReason==='error')setProposal(current=>current?.chatId===event.chatId?undefined:current);
    if (!current || event.chatId !== current.chatId) return;
    if (event.type === 'delta') {
      if(!current.firstTokenAt&&event.text){current.firstTokenAt=new Date().toISOString();update(s=>({...s,chats:s.chats.map(c=>c.id===current.chatId?{...c,messages:c.messages.map(m=>m.id===current.messageId?{...m,firstTokenAt:current.firstTokenAt}:m)}:c)}));}
      current.text += event.text ?? ''; setLiveText(current.text);
    }
    if (event.type === 'status') setAgentStatus(event.text ?? '');
    if (event.threadId) update(s => s.chats.find(c => c.id === event.chatId)?.providerThreadId === event.threadId ? s : ({ ...s, chats: s.chats.map(c => c.id === event.chatId ? { ...c, providerThreadId: event.threadId } : c) }));
    if (event.type === 'completed' || event.type === 'error') {
      const cancelled=event.finishReason==='cancelled';
      const completedAt=new Date().toISOString();
      const finalText = current.text + (event.type === 'error' ? `\n\n${event.text || '응답이 중단되었습니다.'}` : cancelled&&!current.text?'응답을 중지했습니다.':'');
      update(s => ({ ...s, chats: s.chats.map(c => c.id === event.chatId ? { ...c, updatedAt: completedAt, messages: c.messages.map(m => m.id === current.messageId ? { ...m, text: finalText, completedAt,durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(current.startedAt)),firstTokenAt:current.firstTokenAt,status: event.type === 'error' ? 'error' : cancelled?'cancelled':'complete' } : m) } : c) }));
      activeTurn.current = undefined; setRunning(undefined); setLiveText(''); setAgentStatus(''); setApprovals(list => list.filter(a => a.chatId !== event.chatId));
      setQuestions(list=>list.filter(q=>q.chatId!==event.chatId||(!cancelled&&event.type!=='error'&&q.mode==='async')));
    }
  }), [update]);
  async function connect(settings = state.settings.pok) { try { setDataInfo(await api.getDataBundleInfo());setConnection(await api.connectPok(settings)); } catch (e) { setConnection(current=>({ ...current,connected:false,connecting:false,error:String(e) })); } }
  async function importFile() { try { const imported = await api.importBuild(); if (!imported) return; update(s => ({ ...s, builds: [...s.builds, imported], activeBuildId: imported.id })); setView('equipment'); setNotice(`${imported.sourceName} 불러옴`); } catch (e) { setError(String(e)); } }
  async function newBuild() {
    try {
      const info = await api.getDataBundleInfo();
      if (info.status !== 'ready' || !info.defaultTreeVersion || !info.classes?.length) throw new Error(info.error || 'POK 고정 데이터 묶음이 준비되지 않아 새 빌드를 만들 수 없습니다.');
      const next = createBuildDocument('새 빌드', createBlankXml({ defaultTreeVersion: info.defaultTreeVersion, characterClass: info.classes[0] }));
      update(s => ({ ...s, builds: [...s.builds, next], activeBuildId: next.id }));
      setView('equipment');
    } catch (e) { setError(String(e)); }
  }
  function newChat() { const next = createChat(build?.id); update(s => ({ ...s, chats: [next, ...s.chats], activeChatId: next.id })); setView('chat'); }
  const edit = (operation: BuildEdit, label: string) => { if (!build||treeSetEdits.handle(operation,label)) return; try { applyEdit(build.id, operation, label); } catch (e) { setError(String(e)); } };
  function attachCalculation(submitted:Pick<BuildDocument,'id'|'revision'|'xml'>,calculation:Calculation){if(!liveRuntimeId.current||calculation.provenance?.bundleId!==liveRuntimeId.current||calculation.revision!==submitted.revision||calculation.provenance.buildId!==submitted.id||calculation.provenance.revision!==submitted.revision)return false;let attached=false;changeBuild(submitted.id,current=>{if(current.revision!==submitted.revision||current.xml!==submitted.xml)return current;attached=true;return{...current,calculation:preserveWorkspaceEvidence(current.calculation,calculation)};});return attached;}
  useEffect(()=>{
    let alive=true;if(!loaded||!build||!canCalculate)return;
    const submitted=build;setAutoStatus('');
    const timer=setTimeout(()=>{void api.computeBuild(submitted,'workspace').then(async result=>{if(alive){if(result.provenance?.bundleId!==calculationBundleId)throw new Error('계산 중 PoB 출처가 바뀌었습니다. 런타임을 다시 확인해 주세요.');attachCalculation(submitted,result);if(!startupReady){try{await warmDetails({...submitted,calculation:result},calculationBundleId!,()=>alive);}catch{}if(!alive)return;}setStartupReady(true);setAutoStatus(result.result.ok===false?'계산 실패':'');}}).catch(reason=>{if(alive){setAutoStatus('계산 실패');setError(String(reason));}});},0);
    return()=>{alive=false;clearTimeout(timer);};
  },[loaded,build?.id,build?.revision,build?.xml,calculationBundleId,canCalculate,autoRetry]);
  async function refreshRuntime(){const token=++runtimeVersion.current;try{const [runtime,data]=await Promise.all([api.getPobRuntimeInfo(),api.getDataBundleInfo()]);if(token!==runtimeVersion.current)return;liveRuntimeId.current=runtime.status==='ready'?runtime.runtimeId:undefined;setPobInfo(runtime);setDataInfo(data);setAutoRetry(n=>n+1);}catch(reason){setError(String(reason));}}
  async function saveFile(saveAs=false){if(!build)return;const submitted=build;try{const result=await api.saveBuild(submitted,saveAs);if(result){changeBuild(submitted.id,current=>({...current,...(saveAs?{name:result.name}:{}),fileSavedXmlSha256:result.xmlSha256}));setNotice(`파일 저장: ${result.path}`);}}catch(reason){setError(String(reason));}}
  async function send(prompt: string,images:ChatImage[]=[],targetChatId?:string) {
    if (activeTurn.current) return;
    const target = (targetChatId?state.chats.find(c=>c.id===targetChatId):chat) ?? createChat(build?.id);
    const targetBuild=targetChatId?state.builds.find(b=>b.id===target.buildId):build;
    const assistantId = crypto.randomUUID(); const now = new Date().toISOString();
    setQuestions(list=>list.filter(q=>q.chatId!==target.id));
    const messages: Message[] = [...target.messages, { id: crypto.randomUUID(), role: 'user', text: prompt, at: now,images:images.length?images:undefined,status: 'complete' }, { id: assistantId, role: 'assistant', text: '', at: now, status: 'streaming' }];
    const next = { ...target, title: !target.messages.length && target.title === '새 대화' ? (prompt||images[0]?.name||'이미지 대화').slice(0, 35) : target.title, messages, updatedAt: now, buildId: targetBuild?.id };
    update(s => ({ ...s, activeChatId: next.id, chats: s.chats.some(c => c.id === next.id) ? s.chats.map(c => c.id === next.id ? next : c) : [next, ...s.chats] }));
    activeTurn.current = { chatId: next.id, messageId: assistantId, text: '',startedAt:now }; setRunning(next.id); setLiveText(''); setAgentStatus('에이전트 연결 중…');
    try { await flush(); if(activeTurn.current?.messageId!==assistantId)return; await api.sendChat({ chatId: next.id, prompt,images,history: target.messages.filter(m => m.status !== 'streaming'), providerThreadId: target.providerThreadId, build: targetBuild ? { id: targetBuild.id, name: targetBuild.name, revision: targetBuild.revision, xml: targetBuild.xml } : undefined }); }
    catch (e) { if(activeTurn.current?.messageId!==assistantId)return; const completedAt=new Date().toISOString();update(s => ({ ...s, chats: s.chats.map(c => c.id === next.id ? { ...c, messages: c.messages.map(m => m.id === assistantId ? { ...m, text: String(e),completedAt,durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(now)),status: 'error' } : m) } : c) })); activeTurn.current = undefined; setRunning(undefined); }
  }
  async function cancelResponse(){if(!running)return;setAgentStatus('응답 중지 요청 중…');try{await api.cancelChat(running);}catch(e){setError(String(e));}}
  async function answerQuestion(requestId:string,answers:Record<string,string[]>):Promise<void>{
    const question=questions.find(q=>q.requestId===requestId);
    if(!question)throw new Error('이미 종료된 질문입니다.');
    if(activeTurn.current&&activeTurn.current.chatId!==question.chatId)throw new Error('다른 대화의 응답이 끝난 뒤 답변해 주세요.');
    const result=await api.answerAgentQuestion(requestId,answers);
    setQuestions(list=>list.filter(q=>q.requestId!==requestId));
    if(result.continuation==='new-turn'){setQueuedAnswer({chatId:question.chatId,text:result.text||'질문에 답변했습니다.'});return;}
    if(!result.text)return;
    const current=activeTurn.current;
    const now=new Date().toISOString();const nextId=crypto.randomUUID();
    const user:Message={id:crypto.randomUUID(),role:'user',text:result.text,at:now,status:'complete'};
    update(s=>({...s,chats:s.chats.map(c=>c.id===question.chatId?{...c,updatedAt:now,messages:[...c.messages.filter(m=>!current||m.id!==current.messageId||Boolean(current.text)).map(m=>current&&m.id===current.messageId?{...m,text:current.text,completedAt:now,durationMs:Math.max(0,Date.parse(now)-Date.parse(current.startedAt)),status:'complete' as const}:m),user,...(current?[{id:nextId,role:'assistant' as const,text:'',at:now,status:'streaming' as const}]:[])]}:c)}));
    if(current){activeTurn.current={chatId:current.chatId,messageId:nextId,text:'',startedAt:now};setLiveText('');setAgentStatus('답변을 전달했습니다.');}
  }
  function editMessage(id: string, text: string) { if (!chat) return; const index = chat.messages.findIndex(m => m.id === id); update(s => ({ ...s, chats: s.chats.map(c => c.id === chat.id ? { ...c, providerThreadId: undefined, updatedAt: new Date().toISOString(), messages: c.messages.slice(0, index + 1).map(m => m.id === id ? { ...m, text } : m) } : c) })); }
  async function approve(event: AgentEvent, decision: 'accept' | 'decline') { try { await api.resolveApproval(event.requestId!, decision); setApprovals(list => list.filter(a => a.requestId !== event.requestId)); } catch (e) { setError(String(e)); } }
  async function applyProposal() { if (!proposal) return; try { await flush();const next = await api.applyBuildProposal(proposal.proposalId); update(s=>({...s,builds:s.builds.map(build=>build.id===next.id?next:build),pendingProposals:s.pendingProposals?.filter(item=>item.proposalId!==proposal.proposalId)})); setProposal(undefined); setNotice('AI 변경을 적용했습니다. 새 계산이 필요합니다.'); } catch (e) { setError(String(e)); } }
  async function dismissProposal(){if(!proposal)return;try{await api.dismissBuildProposal(proposal.proposalId);update(s=>({...s,pendingProposals:s.pendingProposals?.filter(item=>item.proposalId!==proposal.proposalId)}));setProposal(undefined);}catch(e){setError(String(e));}}
  const sortedChats = [...state.chats].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  if(!startupReady&&(error||loaded&&dataInfo.status==='ready'&&pobInfo.status==='ready'&&(!build||!canCalculate)))setStartupReady(true);
  const startupPending=!startupReady&&!error&&(!loaded||dataInfo.error?.includes('확인 중')||pobInfo.error?.includes('확인 중')||dataInfo.status==='ready'&&pobInfo.status==='ready'&&build&&canCalculate);
  return <div className="window-frame" data-window-chrome={Boolean(api.windowChrome)}>{api.windowChrome&&<WindowTitleBar platform={api.platform}/>}{startupPending&&<div className="startup-screen startup-overlay" role="status"><strong>POK</strong><p>작업 공간을 준비하고 있습니다…</p></div>}<div className="app-shell workspace-shell" inert={startupPending} style={{visibility:startupPending?'hidden':undefined}}><header className="topbar workspace-topbar"><strong className="workspace-brand">POK</strong><div className="build-heading"><div className="build-picker"><select aria-label="현재 빌드" value={build?.id??''} onChange={e=>update(s=>({...s,activeBuildId:e.target.value}))}>{!build&&<option value="">빌드를 가져오세요</option>}{state.builds.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select><button className="icon-button" aria-label="새 빌드" disabled={dataInfo.status!=='ready'} onClick={newBuild}><Plus size={14}/></button></div><small>{build?(build.fileSavedXmlSha256!==undefined&&build.fileSavedXmlSha256===xmlSha256?'파일 저장됨':'파일 미저장'):'독립 PoB 작업 공간'}</small></div><div className="top-actions"><button disabled={!build} onClick={()=>void saveFile()}>저장</button><button disabled={!build} onClick={()=>void saveFile(true)}>다른 이름으로 저장</button><button onClick={()=>setView('exchange')}>Import/Export Build</button><button className="icon-button" aria-label="되돌리기" title="되돌리기" disabled={!build?.undo.length} onClick={()=>build&&undo(build.id)}><Undo2 size={15}/></button><button className="icon-button" aria-label="다시 실행" title="다시 실행" disabled={!build?.redo?.length} onClick={()=>build&&redo(build.id)}><Redo2 size={15}/></button></div>{build&&parsed&&<WorkspaceCharacter build={build} parsed={parsed} runtimeId={calculationBundleId} applyExpected={applyExpected} openTree={()=>setView('tree')}/>}</header>
    <aside className="sidebar"><nav aria-label="주요 메뉴">{navigation.map(({ id, label, icon: Icon }) => <button className="nav-item" key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}><Icon size={17} /><span>{label}</span></button>)}</nav>
      <details className="workspace-management"><summary>빌드·비활성 세트 관리</summary><button onClick={()=>setView('builds')}>빌드 관리</button><button onClick={()=>setView('loadouts')}>통합 구성 · 비활성 세트</button></details><details className="assistant-section"><summary>PoK / AI · 선택 연결</summary><button onClick={newChat}>새 대화</button><div className="history-heading"><span>최근 대화</span><button className="icon-button" aria-label="새 대화" onClick={newChat}><Plus size={16} /></button></div><div className="history-list scroll">{sortedChats.map(c => <div className="history-row" key={c.id} data-active={c.id === chat?.id && view === 'chat'}><button className="history-title" onClick={() => { update(s => ({ ...s, activeChatId: c.id, activeBuildId: c.buildId ?? s.activeBuildId })); setView('chat'); }}>{c.pinned && <Pin size={11} />}<span>{c.title}</span></button><details className="history-menu"><summary aria-label={`${c.title} 대화 관리`}><MoreHorizontal size={15} /></summary><div className="menu"><button onClick={() => setRename({ id: c.id, title: c.title })}>이름 변경</button><button onClick={() => update(s => ({ ...s, chats: s.chats.map(x => x.id === c.id ? { ...x, pinned: !x.pinned } : x) }))}>{c.pinned ? '고정 해제' : '고정'}</button><button disabled={running === c.id} onClick={() => { setDeleted(c); update(s => ({ ...s, chats: s.chats.filter(x => x.id !== c.id), activeChatId: s.activeChatId === c.id ? undefined : s.activeChatId })); }}>대화 삭제</button></div></details></div>)}</div></details><div className="sidebar-bottom"><button className="nav-item" onClick={()=>setView('settings')}><Settings2 size={16}/>설정</button><span className={`connection-dot ${connection.connected ? 'online' : ''}`} /><button className="text-button" onClick={() => setView('settings')}>{connection.connecting ? 'pok 연결 중…' : connection.connected ? connection.bridge?.available?'pok 브리지 연결됨':'pok 연결됨 · 브리지 없음' : 'pok 연결 설정'}</button></div>
    </aside>
    <main className="main">
      {(error || parsedResult.error) && <div className="error-banner" role="alert"><span>{error || parsedResult.error}</span><button aria-label="오류 닫기" onClick={() => setError('')}><X size={15} /></button></div>}
      {build&&dataInfo.status==='ready'&&!catalogEnabled&&<div className="error-banner" role="status">{catalogState.reason}</div>}
      <div className={`workspace ${showStats ? 'with-stats' : ''}`}><div className="content">
        {view === 'exchange' ? <BuildExchangeView build={build} importFile={()=>void importFile()} onError={setError} onExport={path=>setNotice(`내보내기: ${path}`)}/> : !loaded ? <div className="empty-state"><h1>작업 공간을 불러오는 중…</h1>{error && <button onClick={() => location.reload()}>다시 시도</button>}</div> : view === 'settings' ? <SettingsView pobInfo={pobInfo} dataInfo={dataInfo} recheck={refreshRuntime} settings={state.settings} save={settings => update(s => ({ ...s, settings }))} connect={connect} connection={connection} /> : view === 'chat' ? <ChatView chat={chat} running={Boolean(running)} liveText={running === chat?.id ? liveText : ''} status={running && running !== chat?.id ? '다른 대화에서 에이전트 실행 중' : agentStatus} send={(text,images) => void send(text,images)} cancel={() => void cancelResponse()} editMessage={editMessage} connected={connection.connected} engineConnecting={connection.connecting} agentSettings={state.settings.agent} changeAgentSettings={patch=>update(s=>({...s,settings:{...s.settings,agent:{...s.settings.agent,...patch}}}))} question={questions.find(q=>q.chatId===chat?.id)} questionBusy={Boolean(running&&running!==chat?.id)} answerQuestion={answerQuestion} /> : view === 'builds' ? <BuildsView state={state} update={update} open={id=>{update(s=>({...s,activeBuildId:id}));setView('equipment');}} create={()=>void newBuild()} importFile={()=>void importFile()} lockedIds={state.chats.filter(c=>c.id===running&&c.buildId).map(c=>c.buildId!)} /> : view === 'compare' ? <CompareView state={state} update={update} runtimeId={calculationBundleId} applyExpected={applyExpected} changed={attachCalculation} /> : !build || !parsed ? <div className="empty-state"><FolderOpen size={36} /><h1>빌드를 가져와 시작하세요</h1><p>PoB XML·공유 코드 또는 POK 문서를 불러옵니다.</p>{dataInfo.status!=='ready'&&<p className="warning">{dataInfo.error||'새 빌드를 만들 게임 데이터 묶음이 없습니다.'}</p>}<div className="actions"><button className="primary" onClick={() => void importFile()}>빌드 가져오기</button><button disabled={dataInfo.status!=='ready'} onClick={newBuild}>새 빌드</button></div></div> : <>
          {view === 'equipment' && <EquipmentView build={build} getRuntimeId={()=>liveRuntimeId.current} focus={workspaceLocation?.view==='equipment'?workspaceLocation:undefined} key={build.id} parsed={parsed} edit={edit} catalogEnabled={catalogEnabled} runtimeReady={pobInfo.status==='ready'} buildXml={build.xml} buildId={build.id} buildRevision={build.revision} runtimeId={calculationBundleId} applyExpected={applyExpected} />}
          {view === 'skills' && <SkillsView getRuntimeId={()=>liveRuntimeId.current} getBuild={workspace.getBuild} focusGroupId={workspaceLocation?.view==='skills'?workspaceLocation.groupId:undefined} key={build.id} build={build} runtimeId={calculationBundleId} applyExpected={applyExpected} calculated={attachCalculation} parsed={parsed} edit={edit} catalogEnabled={catalogEnabled} inspection={inspection.data||inspection.layout} inspectionCurrent={Boolean(inspection.data)} inspectionPending={inspection.pending} inspectionError={inspection.error} />}
          {view === 'tree' && <TreeView focusNodeId={workspaceLocation?.view==='tree'?workspaceLocation.nodeId:undefined} key={build.id} build={build} runtimeId={calculationBundleId} applyExpected={applyExpected} calculated={attachCalculation} parsed={parsed} connected={connection.connected} edit={edit} editable={canCalculate} canInitialize={pobInfo.status==='ready'} />}
          {view === 'party' && <PartyView key={build.id} build={build} builds={state.builds} parsed={parsed} runtimeId={calculationBundleId} edit={edit} applyExpected={applyExpected} changed={attachCalculation}/>}
          {view === 'loadouts' && <LoadoutsView key={build.id} build={build} parsed={parsed} runtimeId={calculationBundleId} applyExpected={applyExpected} calculated={attachCalculation}/>}
          {view === 'notes' && <NotesView key={build.id} build={build} parsed={parsed} getBuild={workspace.getBuild} applyExpected={applyExpected}/>}
          {view === 'config' && <ConfigView focusField={workspaceLocation?.view==='config'?workspaceLocation.field:undefined} key={build.id} build={build} runtimeId={calculationBundleId} applyExpected={applyExpected} calculated={attachCalculation} parsed={parsed} edit={edit} inspection={inspection.data||inspection.layout} inspectionCurrent={Boolean(inspection.data)} inspectionPending={inspection.pending} inspectionError={inspection.error} />}
          {view === 'calculations' && <CalcsView navigate={navigate} key={build.id} build={build} parsed={parsed} runtimeId={calculationBundleId} edit={edit}/>}
        </>}
      </div>{showStats && <StatsRail navigate={navigate} build={build!} parsed={parsed!} bundleId={calculationBundleId} xmlSha256={xmlSha256}  onDetails={() => setView('calculations')} />}</div>
      <footer className="statusbar"><span>{autoStatus==='계산 실패'&&<button onClick={()=>void refreshRuntime()}>계산 실패 · 다시 시도</button>}{(treeSetEdits.pending?'원본 패시브 세트 확인 중…':'') || (connection.connecting ? "pok 연결 중…" : !connection.connected&&connection.error ? "pok 연결 실패: "+connection.error : "") || notice || (build ? build.name : '로컬 작업 공간')}{!isDesktop && ' · 브라우저 개발 미리보기'}</span>{treeSetEdits.pending&&<button onClick={treeSetEdits.cancel}>세트 변경 취소</button>}<span role="status">작업 복구 {saveStatus}</span></footer>
    </main>
    {deleted && <div className="toast" role="status">대화를 삭제했습니다.<button onClick={() => { update(s => ({ ...s, chats: [deleted, ...s.chats] })); setDeleted(undefined); }}>되돌리기</button><button aria-label="알림 닫기" onClick={() => setDeleted(undefined)}><X size={14} /></button></div>}
    {rename && <div className="modal-backdrop"><form className="modal" role="dialog" aria-modal="true" aria-label="대화 이름 변경" onSubmit={e => { e.preventDefault(); if (rename.title.trim()) update(s => ({ ...s, chats: s.chats.map(c => c.id === rename.id ? { ...c, title: rename.title.trim() } : c) })); setRename(undefined); }}><h2>대화 이름 변경</h2><input autoFocus aria-label="대화 제목" value={rename.title} onChange={e => setRename({ ...rename, title: e.target.value })} /><div className="actions"><button type="button" onClick={() => setRename(undefined)}>취소</button><button className="primary">저장</button></div></form></div>}
    {approvals[0] && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label="에이전트 승인 요청"><h2>에이전트 승인 요청</h2><p>{approvals[0].text}</p><pre>{JSON.stringify(approvals[0].details, null, 2)}</pre><div className="actions"><button onClick={() => void approve(approvals[0], 'decline')}>거절</button><button className="primary" onClick={() => void approve(approvals[0], 'accept')}>이 요청 허용</button></div></section></div>}
    {proposal && (!proposal.chatId||running!==proposal.chatId) && !approvals.length && <div className="modal-backdrop"><section className="modal proposal" role="dialog" aria-modal="true" aria-label="AI 빌드 변경 검토"><h2>빌드 수정 제안</h2><p>{proposal.summary}</p>{Boolean(proposal.changes?.length)&&<ul>{proposal.changes!.map(change=><li key={change}>{change}</li>)}</ul>}<p className="muted">기준 리비전 {proposal.baseRevision} · 적용 후 되돌릴 수 있습니다.</p><details><summary>제안된 PoB XML 확인</summary><pre>{proposal.xml}</pre></details><div className="actions"><button onClick={() => void dismissProposal()}>닫기</button><button className="primary" onClick={() => void applyProposal()}>검토한 변경 적용</button></div></section></div>}
  </div></div>;
}
