import { createHash, randomUUID } from 'node:crypto';
import type { BuildDocument, BuildProposal, BuildProposalDraft } from '../shared/contracts';
import { parseBuild } from '../shared/pob-document';
import {describeBuildChanges} from '../shared/build-changes';
import {commitBuildXml} from '../shared/build-history';
import {pokBridgeIdentityEqual, validatePokProposalBridgeBinding, type PokBridgeIdentity} from '../shared/pok-bridge';

export function xmlHash(xml: string): string { return createHash('sha256').update(xml, 'utf8').digest('hex'); }

export interface ProposalContext { bundleId:string; standalonePobCommit?:string; bridgeIdentity?:PokBridgeIdentity }
function context(value:string|ProposalContext):ProposalContext{return typeof value==='string'?{bundleId:value}:value;}

export function assertProposalContext(proposal: BuildProposalDraft, build: BuildDocument | undefined, current: string|ProposalContext): asserts build is BuildDocument {
  const expected=context(current);
  if (!expected.bundleId || proposal.bundleId !== expected.bundleId) throw new Error('제안의 데이터 버전이 현재 묶음과 다릅니다. 다시 제안받으세요.');
  if(expected.standalonePobCommit&&proposal.standalonePobCommit!==expected.standalonePobCommit)throw new Error('제안의 독립 PoB 런타임이 현재 버전과 다릅니다. 다시 제안받으세요.');
  if(proposal.bridge){
    const binding=validatePokProposalBridgeBinding(proposal.bridge);
    if(!expected.bridgeIdentity||!pokBridgeIdentityEqual(binding.identity,expected.bridgeIdentity))throw new Error('제안의 PoK 브리지 실행 버전이 현재 연결과 다릅니다. 같은 엔진에 다시 연결해 주세요.');
  }else if(expected.bridgeIdentity)throw new Error('PoK 브리지 제안 근거가 없습니다. 현재 문서 후보를 다시 생성해 주세요.');
  if (!build || build.id !== proposal.buildId || build.revision !== proposal.baseRevision
    || xmlHash(build.xml) !== proposal.baseXmlSha256) throw new Error('제안 이후 빌드가 변경됐습니다. 현재 문서로 다시 제안받으세요.');
}

export class BuildProposals {
  private proposals = new Map<string, BuildProposal>();
  private owners = new Map<string, {chatId:string; pending:boolean}>();
  constructor(initial:BuildProposal[]=[]){for(const proposal of initial){parseBuild(proposal.xml);this.proposals.set(proposal.proposalId,structuredClone(proposal));}}
  clear(): void { this.proposals.clear(); this.owners.clear(); }
  finishChat(chatId:string, success:boolean):boolean {
    let changed=false;
    for(const [id,owner] of this.owners)if(owner.chatId===chatId){
      if(success){owner.pending=false;changed=true;}else{this.remove(id);changed=true;}
    }
    return changed;
  }
  register(draft: BuildProposalDraft, build: BuildDocument | undefined, current: string|ProposalContext, chatId?:string): BuildProposal {
    assertProposalContext(draft, build, current);
    parseBuild(draft.xml);
    const changes=describeBuildChanges(build.xml,draft.xml);
    const proposal = { ...structuredClone(draft), proposalId: randomUUID(), changes,createdAt:new Date().toISOString() };
    // Keep only the newest proposal per build; bound memory when many chats are open.
    for (const [id, old] of this.proposals) if (old.buildId === draft.buildId) this.remove(id);
    if (this.proposals.size >= 30) this.remove(this.proposals.keys().next().value!);
    this.proposals.set(proposal.proposalId, proposal);
    if(chatId)this.owners.set(proposal.proposalId,{chatId,pending:true});
    return proposal;
  }
  prepare(id: string, build: BuildDocument | undefined, current: string|ProposalContext): BuildDocument {
    const proposal = this.proposals.get(id);
    if (!proposal) throw new Error('이 제안은 만료되었습니다. 다시 제안받으세요.');
    if(this.owners.get(id)?.pending)throw new Error('응답이 아직 진행 중입니다. 완료 후 변경을 검토해 주세요.');
    assertProposalContext(proposal, build, current);
    parseBuild(proposal.xml);
    const next=commitBuildXml(build,proposal.xml,'AI 빌드 제안 적용');
    if(!proposal.bridge)return next;
    return{...next,bridgeEvidence:[...(build.bridgeEvidence||[]),{...structuredClone(proposal.bridge),proposalId:proposal.proposalId,appliedRevision:next.revision,appliedAt:new Date().toISOString()}].slice(-30)};
  }
  get(id: string): BuildProposal | undefined { return this.proposals.get(id); }
  remove(id: string): void { this.proposals.delete(id); this.owners.delete(id); }
  list():BuildProposal[]{return[...this.proposals.values()].map(proposal=>structuredClone(proposal));}
  reviewable():BuildProposal[]{return[...this.proposals.entries()].filter(([id])=>!this.owners.get(id)?.pending).map(([,proposal])=>structuredClone(proposal));}
}
