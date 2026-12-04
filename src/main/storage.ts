import { mkdir, readFile, writeFile, rename, copyFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppState } from '../shared/contracts';
import { createDefaultState } from '../shared/state';
import {projectComparisonSide} from '../shared/build-comparison';
import {validateSkillTextEvidence} from '../shared/pob-skill-groups';
import {validatePokProposalBridgeBinding} from '../shared/pok-bridge';

const MAX_BYTES = 64 * 1024 * 1024;
export function validateState(value: unknown): asserts value is AppState {
  const s = value as AppState;
  if (!s || s.schemaVersion !== 1 || !Array.isArray(s.chats) || !Array.isArray(s.builds) ||
      !s.settings || !s.settings.agent || !s.settings.pok || !s.settings.trade) {
    throw new Error('지원하지 않거나 손상된 POK 저장 형식입니다.');
  }
  if (!['codex', 'claude'].includes(s.settings.agent.provider) ||
      !['checkout', 'bundled'].includes(s.settings.pok.mode) ||
      !['system', 'dark', 'light'].includes(s.settings.theme) ||
      !['compact', 'comfortable'].includes(s.settings.density)) throw new Error('설정 형식이 올바르지 않습니다.');
  for (const value of [s.settings.agent.executable, s.settings.agent.model, s.settings.pok.root,
    s.settings.pok.python, s.settings.pok.luajit, s.settings.trade.league]) {
    if (typeof value !== 'string') throw new Error('설정 값은 문자열이어야 합니다.');
  }
  if(s.settings.agent.reasoningEffort!==undefined&&typeof s.settings.agent.reasoningEffort!=='string')throw new Error('추론 수준 설정이 올바르지 않습니다.');
  if(s.settings.pok.autoConnect!==undefined&&typeof s.settings.pok.autoConnect!=='boolean')throw new Error('PoK 자동 연결 설정이 올바르지 않습니다.');
  const ids = new Set<string>();
  function document(b:AppState['builds'][number]){
    if (!b || typeof b.id !== 'string' || ids.has(b.id) || typeof b.name !== 'string' ||
        !Number.isSafeInteger(b.revision) || b.revision < 0 || typeof b.xml !== 'string' ||
        typeof b.originalXml !== 'string' || !Array.isArray(b.undo)) throw new Error('빌드 문서 형식이 올바르지 않습니다.');
    ids.add(b.id);
  if(b.fileSavedXmlSha256!==undefined&&(typeof b.fileSavedXmlSha256!=='string'||!/^[a-f0-9]{64}$/.test(b.fileSavedXmlSha256)))throw new Error('파일 저장 기록이 올바르지 않습니다.');
    if(b.inputEvidence!==undefined){if(!Array.isArray(b.inputEvidence))throw new Error('가져오기 원문 기록이 올바르지 않습니다.');for(const input of b.inputEvidence)validateSkillTextEvidence(input);}
    if(b.folder!==undefined&&typeof b.folder!=='string')throw new Error('빌드 폴더가 올바르지 않습니다.');
    for(const history of [b.undo,b.redo])if(history!==undefined&&(!Array.isArray(history)||history.some(h=>!h||typeof h.xml!=='string'||typeof h.label!=='string')))throw new Error('편집 기록이 올바르지 않습니다.');
    if(b.copiedFrom!==undefined&&(!b.copiedFrom||typeof b.copiedFrom.buildId!=='string'||!Number.isSafeInteger(b.copiedFrom.revision)||b.copiedFrom.revision<0))throw new Error('빌드 복사 출처가 올바르지 않습니다.');
    if(b.bridgeEvidence!==undefined){
      if(!Array.isArray(b.bridgeEvidence)||b.bridgeEvidence.length>30)throw new Error('PoK 브리지 적용 근거가 올바르지 않습니다.');
      for(const evidence of b.bridgeEvidence){
        validatePokProposalBridgeBinding(evidence);
        if(typeof evidence.proposalId!=='string'||!Number.isSafeInteger(evidence.appliedRevision)||evidence.appliedRevision<1||typeof evidence.appliedAt!=='string'||!Number.isFinite(Date.parse(evidence.appliedAt)))throw new Error('PoK 브리지 적용 기록이 올바르지 않습니다.');
      }
    }
  }
  for(const b of s.builds)document(b);
  if(s.pendingProposals!==undefined){
    if(!Array.isArray(s.pendingProposals)||s.pendingProposals.length>30)throw new Error('대기 중인 PoK 제안 기록이 올바르지 않습니다.');
    const proposalIds=new Set<string>();
    for(const proposal of s.pendingProposals){
      if(!proposal||typeof proposal.proposalId!=='string'||proposalIds.has(proposal.proposalId)||typeof proposal.buildId!=='string'
        ||!Number.isSafeInteger(proposal.baseRevision)||proposal.baseRevision<0||!/^[a-f0-9]{64}$/.test(proposal.baseXmlSha256)
        ||typeof proposal.bundleId!=='string'||typeof proposal.xml!=='string'||typeof proposal.summary!=='string'||!Array.isArray(proposal.changes)
        ||proposal.changes.some(change=>typeof change!=='string')||typeof proposal.createdAt!=='string'||!Number.isFinite(Date.parse(proposal.createdAt)))throw new Error('대기 중인 PoK 제안 형식이 올바르지 않습니다.');
      proposalIds.add(proposal.proposalId);
      if(proposal.standalonePobCommit!==undefined&&!/^[a-f0-9]{40}$/.test(proposal.standalonePobCommit))throw new Error('제안의 독립 PoB 커밋이 올바르지 않습니다.');
      if(proposal.bridge!==undefined)validatePokProposalBridgeBinding(proposal.bridge);
    }
  }
  if(s.trash!==undefined){
    if(!Array.isArray(s.trash))throw new Error('삭제 보관함이 올바르지 않습니다.');
    for(const record of s.trash){if(!record||!Number.isSafeInteger(record.index)||record.index<0||!Array.isArray(record.chatIds)||record.chatIds.some(id=>typeof id!=='string')||typeof record.deletedAt!=='string'||!Number.isFinite(Date.parse(record.deletedAt)))throw new Error('삭제 보관 기록이 올바르지 않습니다.');document(record.build);}
  }
  if(s.folders!==undefined&&(!Array.isArray(s.folders)||s.folders.some(f=>typeof f!=='string')))throw new Error('폴더 목록이 올바르지 않습니다.');
  if(s.comparisons!==undefined){
    if(!Array.isArray(s.comparisons))throw new Error('비교 기록이 올바르지 않습니다.');
    const comparisonIds=new Set<string>();
    for(const record of s.comparisons){
      if(!record||typeof record.id!=='string'||comparisonIds.has(record.id)||typeof record.at!=='string'||!Number.isFinite(Date.parse(record.at)))throw new Error('비교 기록의 식별자가 올바르지 않습니다.');
      comparisonIds.add(record.id);
      for(const side of [record.left,record.right]){
        const b=side?.snapshot;
        if(!b||typeof b.id!=='string'||typeof b.name!=='string'||typeof b.xml!=='string'||!Number.isSafeInteger(b.revision)||b.revision<0||!side.selection||typeof side.selection!=='object'||Array.isArray(side.selection))throw new Error('비교 입력이 올바르지 않습니다.');
        if(Object.entries(side.selection).some(([key,value])=>!['items','skills','tree','config'].includes(key)||(value!==undefined&&typeof value!=='string')))throw new Error('비교 세트 선택이 올바르지 않습니다.');
        // Validate the retained XML and referenced sets before it can reach the renderer.
        projectComparisonSide(side);
        if(side.error!==undefined&&typeof side.error!=='string')throw new Error('비교 오류가 올바르지 않습니다.');
        const c=side.calculation;
        if(c&&(!Number.isSafeInteger(c.revision)||c.revision!==b.revision||typeof c.at!=='string'||!Number.isFinite(Date.parse(c.at))||!c.result||typeof c.result!=='object'||Array.isArray(c.result)||!Array.isArray(c.restoreNotes)))throw new Error('비교 계산 기록이 올바르지 않습니다.');
      }
    }
  }
  const chats = new Set<string>();
  for (const c of s.chats) {
    if (!c || typeof c.id !== 'string' || chats.has(c.id) || typeof c.title !== 'string' ||
        !Array.isArray(c.messages)) throw new Error('대화 저장 형식이 올바르지 않습니다.');
    chats.add(c.id);
    for (const m of c.messages) {
      if (!m || typeof m.text !== 'string' || !['user','assistant','system'].includes(m.role)) throw new Error('메시지 형식이 올바르지 않습니다.');
      if(m.images!==undefined&&(!Array.isArray(m.images)||m.images.length>4||m.images.some(image=>!image||!/^[a-f0-9]{64}$/.test(image.id)||typeof image.name!=='string'||typeof image.mimeType!=='string'||!Number.isSafeInteger(image.size)||image.size<1||image.size>4*1024*1024)))throw new Error('이미지 첨부 정보가 올바르지 않습니다.');
      if(m.completedAt!==undefined&&(typeof m.completedAt!=='string'||!Number.isFinite(Date.parse(m.completedAt))))throw new Error('응답 완료 시각이 올바르지 않습니다.');
      if(m.durationMs!==undefined&&(!Number.isFinite(m.durationMs)||m.durationMs<0))throw new Error('응답 소요 시간이 올바르지 않습니다.');
    }
  }
}
export class StateStore {
  readonly path: string;
  readonly backupPath: string;
  recoveryMessage = '';
  private queue: Promise<void> = Promise.resolve();
  constructor(readonly directory: string, private defaults = createDefaultState) {
    this.path = join(directory, 'workspace.v1.json');
    this.backupPath = this.path + '.bak';
  }
  private async read(path: string): Promise<AppState> {
    const data = await readFile(path);
    if (data.byteLength > MAX_BYTES) throw new Error('저장 파일이 64 MB 제한을 넘습니다.');
    const result: unknown = JSON.parse(data.toString('utf8'));
    validateState(result);
    return result;
  }
  async load(): Promise<AppState> {
    await this.queue;
    await mkdir(this.directory, { recursive: true });
    try { return await this.read(this.path); }
    catch (error) {
      const absent = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (absent) {
        try { await access(this.backupPath); } catch { return this.defaults(); }
      }
      // Never overwrite a damaged primary before recovering or preserving it.
      if (!absent) await copyFile(this.path, join(this.directory, 'workspace.corrupt-' + Date.now() + '.json'));
      try {
        const recovered = await this.read(this.backupPath);
        this.recoveryMessage = '저장 파일 오류로 마지막 정상 백업을 불러왔습니다. 손상 파일은 데이터 폴더에 보존했습니다.';
        await this.write(recovered, false);
        return recovered;
      } catch (backupError) {
        throw new Error('저장 파일과 백업을 읽지 못했습니다. 데이터 폴더의 파일을 보존했습니다. ' + String(backupError));
      }
    }
  }
  save(state: AppState): Promise<void> {
    validateState(state);
    const snapshot = JSON.parse(JSON.stringify(state)) as AppState;
    const next = this.queue.then(() => this.write(snapshot, true));
    this.queue = next.catch(() => undefined);
    return next;
  }
  async flush(): Promise<void> { await this.queue; }
  private async write(state: AppState, backup: boolean): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const json = JSON.stringify(state, null, 2);
    if (Buffer.byteLength(json) > MAX_BYTES) throw new Error('저장 내용이 64 MB 제한을 넘습니다.');
    const temporary = this.path + '.' + randomUUID() + '.tmp';
    // flush=true syncs before rename, so a crash cannot leave half a JSON document.
    await writeFile(temporary, json, { encoding: 'utf8', flush: true, mode: 0o600 });
    if (backup) {
      try { await this.read(this.path); await copyFile(this.path, this.backupPath); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }
    await rename(temporary, this.path);
  }
}
