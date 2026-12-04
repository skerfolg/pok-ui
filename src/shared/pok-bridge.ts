import type { RuntimeIdentity } from './game-data';

export const POK_UI_BRIDGE_FORMAT = 'pok.ui-bridge.v1' as const;
export const POK_UI_BRIDGE_ERROR_FORMAT = 'pok.ui-bridge.error.v1' as const;

export const POK_UI_BRIDGE_TOOLS = [
  'compute_pob_xml',
  'render_pob_item',
  'get_tool_result',
  'get_execution_status',
  'cancel_execution',
  'read_execution_result',
  'recover_execution',
] as const;

export const POK_UI_DOCUMENT_TOOLS = [
  'capture_design_material',
  'inspect_pob_document',
  'edit_pob_document',
  'compute_pob_document',
  'read_pob_document',
] as const;

export const POK_UI_BRIDGE_ERROR_CODES = [
  'STALE_REVISION',
  'CANCELLED',
  'TIMEOUT',
  'NOT_FOUND',
  'INCOMPATIBLE_RUNTIME',
  'INTERNAL',
] as const;

export type PokUiBridgeTool = typeof POK_UI_BRIDGE_TOOLS[number] | typeof POK_UI_DOCUMENT_TOOLS[number];
export type PokBridgeErrorCode = typeof POK_UI_BRIDGE_ERROR_CODES[number];

export interface PokUiBridgeCapability {
  format: typeof POK_UI_BRIDGE_FORMAT;
  version: 1;
  tools: PokUiBridgeTool[];
  errorCodes: PokBridgeErrorCode[];
  identity: { format:'pok.runtime-identity.v1'; apiVersion:1 };
  execution: { format:'pok.execution-ref.v1'; requestMeta:'_meta.pok_execution'; resultMeta:'_meta.pok_execution'; maximumTimeoutSeconds:number };
  storedResults: { format:'pok.stored-tool-result.v1'; reader:'get_tool_result'; mode:'json' };
}

export interface PokBridgeIdentity {
  format: typeof POK_UI_BRIDGE_FORMAT;
  loadedCommit: string;
  sourceCommit: string;
  pobCommit: string;
  runtime: RuntimeIdentity;
}

export interface PokArtifactRef {
  artifact_id: string;
  name: string;
  sha256: string;
  media_type?: string;
}

export interface PokDocumentCandidate {
  xmlRef: PokArtifactRef;
  xmlRevision: string;
  parentRevision?: string;
  manifestSha256?: string;
}

export interface PokDocumentMeasurementRef {
  format: 'pok.document-measurement-ref.v1';
  artifact_id: string;
  sha256: string;
  manifest_sha256: string;
}

export interface PokExecutionRef {
  format: 'pok.execution-ref.v1';
  server_instance: string;
  request_id: string;
}

export interface PokStoredResultRef {
  $pok_result: string;
  path: string;
}

export interface PokStoredResultNotice {
  stored_tool_result: true;
  result_ref: PokStoredResultRef;
  payload_sha256: string;
  result_sha256: string;
  result_bytes: number;
  normalization?: unknown;
}

/** Exact convenience-tool request shapes intentionally owned by pok-ui. */
export type ComputePobXmlRequest = { xml:string; stats:string[] } & Record<string,unknown>;
export type ComputePobXmlResponse = Record<string,unknown>;
export type RenderPobItemRequest<TRequest=unknown> = { request:TRequest } & Record<string,unknown>;

export function supportsPokDocumentWorkflow(capability:PokUiBridgeCapability|undefined):boolean{
  return Boolean(capability&&POK_UI_DOCUMENT_TOOLS.every(name=>capability.tools.includes(name)));
}

export interface PokBridgeErrorEnvelope {
  format: typeof POK_UI_BRIDGE_ERROR_FORMAT;
  code: PokBridgeErrorCode;
  message: string;
  details?: unknown;
  recoverable?: boolean;
  execution_ref?: PokExecutionRef;
}

export interface PokBridgeStatus {
  available: boolean;
  capability?: PokUiBridgeCapability;
  identity?: PokBridgeIdentity;
  reason?: string;
}

export interface PokProposalBridgeBinding {
  identity: PokBridgeIdentity;
  candidate: PokDocumentCandidate;
  measurement?: {
    ref: PokDocumentMeasurementRef;
    xmlRevision: string;
  };
  executionRef?: PokExecutionRef;
  resultRef?: PokStoredResultRef;
}

export interface AppliedPokBridgeEvidence extends PokProposalBridgeBinding {
  proposalId: string;
  appliedRevision: number;
  appliedAt: string;
}

type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function string(value: unknown, name: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32_768 || (pattern && !pattern.test(value))) {
    throw new Error(`${name} 형식이 올바르지 않습니다.`);
  }
  return value;
}

const commitPattern = /^[a-f0-9]{7,64}$/;
const shaPattern = /^sha256:[a-f0-9]{64}$/;
const rawShaPattern = /^[a-f0-9]{64}$/;
const requestPattern = /^[a-f0-9]{32}$/;

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) throw new Error(`${name} 형식이 올바르지 않습니다.`);
  return [...value];
}

export function validatePokUiBridgeCapability(value: unknown): PokUiBridgeCapability {
  if (!isRecord(value) || value.format !== POK_UI_BRIDGE_FORMAT || value.version !== 1) {
    throw new Error('PoK UI 브리지 버전을 지원하지 않습니다.');
  }
  const declaredTools = stringList(value.tools, 'PoK UI 브리지 도구');
  const declaredErrors = stringList(value.error_codes, 'PoK UI 브리지 오류 코드');
  const missingTools = POK_UI_BRIDGE_TOOLS.filter(name => !declaredTools.includes(name));
  const missingErrors = POK_UI_BRIDGE_ERROR_CODES.filter(code => !declaredErrors.includes(code));
  if (missingTools.length) throw new Error(`PoK UI 브리지 필수 도구가 없습니다: ${missingTools.join(', ')}`);
  if (missingErrors.length) throw new Error(`PoK UI 브리지 오류 코드가 없습니다: ${missingErrors.join(', ')}`);
  if(!isRecord(value.identity)||value.identity.format!=='pok.runtime-identity.v1'||value.identity.api_version!==1)throw new Error('PoK UI 브리지 runtime identity 계약이 올바르지 않습니다.');
  if(!isRecord(value.execution)||value.execution.format!=='pok.execution-ref.v1'||value.execution.request_meta!=='_meta.pok_execution'||value.execution.result_meta!=='_meta.pok_execution'||typeof value.execution.maximum_timeout_s!=='number'||!Number.isFinite(value.execution.maximum_timeout_s)||value.execution.maximum_timeout_s<1800)throw new Error('PoK UI 브리지 실행 메타데이터 또는 최대 예산 계약이 올바르지 않습니다.');
  if(!isRecord(value.stored_results)||value.stored_results.format!=='pok.stored-tool-result.v1'||value.stored_results.reader!=='get_tool_result'||value.stored_results.mode!=='json')throw new Error('PoK UI 브리지 저장 결과 계약이 올바르지 않습니다.');
  const knownTools=[...POK_UI_BRIDGE_TOOLS,...POK_UI_DOCUMENT_TOOLS];
  return {
    format: POK_UI_BRIDGE_FORMAT,
    version: 1,
    tools: declaredTools.filter((name):name is PokUiBridgeTool=>knownTools.includes(name as PokUiBridgeTool)),
    errorCodes: [...POK_UI_BRIDGE_ERROR_CODES],
    identity:{format:'pok.runtime-identity.v1',apiVersion:1},
    execution:{format:'pok.execution-ref.v1',requestMeta:'_meta.pok_execution',resultMeta:'_meta.pok_execution',maximumTimeoutSeconds:value.execution.maximum_timeout_s},
    storedResults:{format:'pok.stored-tool-result.v1',reader:'get_tool_result',mode:'json'},
  };
}

export function findPokUiBridgeCapability(value: unknown): PokUiBridgeCapability | undefined {
  if (!isRecord(value)) return undefined;
  const direct = value[POK_UI_BRIDGE_FORMAT];
  const named = value.ui_bridge;
  const candidate = direct ?? named ?? Object.values(value).find(entry => isRecord(entry) && entry.format === POK_UI_BRIDGE_FORMAT);
  return candidate === undefined ? undefined : validatePokUiBridgeCapability(candidate);
}

export function validatePokBridgeIdentity(value: unknown): PokBridgeIdentity {
  if (!isRecord(value) || value.format !== POK_UI_BRIDGE_FORMAT) throw new Error('PoK UI 브리지 식별자가 올바르지 않습니다.');
  const runtime=validateRuntimeIdentity(value.runtime);
  const pobCommit=string(value.pobCommit, 'PoB 커밋', /^[a-f0-9]{40}$/);
  if(runtime.pob.commit!==pobCommit)throw new Error('PoK runtime identity와 브리지 PoB 커밋이 다릅니다.');
  return {
    format: POK_UI_BRIDGE_FORMAT,
    loadedCommit: string(value.loadedCommit, '엔진 로드 커밋', commitPattern),
    sourceCommit: string(value.sourceCommit, '엔진 소스 커밋', commitPattern),
    pobCommit,
    runtime,
  };
}

export function pokBridgeIdentityEqual(left: PokBridgeIdentity, right: PokBridgeIdentity): boolean {
  return left.format === right.format && left.loadedCommit === right.loadedCommit
    && left.sourceCommit === right.sourceCommit && left.pobCommit === right.pobCommit
    && JSON.stringify(left.runtime)===JSON.stringify(right.runtime);
}

export function bridgeIdentityFromServerInfo(value: unknown): PokBridgeIdentity {
  if (!isRecord(value)) throw new Error('PoK UI 브리지 런타임 식별 정보가 없습니다.');
  const runtimeIdentity=validateRuntimeIdentity(value.identity);
  const declaration=value.pob_runtime_declaration;
  if(declaration!==undefined&&(!isRecord(declaration)||declaration.format!=='pok.pob-runtime-declaration.v1'||declaration.pob_commit!==runtimeIdentity.pob.commit))throw new Error('PoK UI 브리지 PoB 선언이 runtime identity와 다릅니다.');
  return validatePokBridgeIdentity({
    format: POK_UI_BRIDGE_FORMAT,
    loadedCommit: value.loaded_commit,
    sourceCommit: value.source_commit,
    pobCommit: runtimeIdentity.pob.commit,
    runtime:runtimeIdentity,
  });
}

export function validateRuntimeIdentity(value:unknown):RuntimeIdentity{
  if(!isRecord(value)||value.apiVersion!==1||!isRecord(value.pok)||!isRecord(value.pob)||!isRecord(value.kb)||!isRecord(value.capabilities))throw new Error('PoK runtime identity 형식이 올바르지 않습니다.');
  const digest=(input:unknown,name:string)=>string(input,name,rawShaPattern);
  const flag=(input:unknown,name:string)=>{if(typeof input!=='boolean')throw new Error(`${name} 형식이 올바르지 않습니다.`);return input;};
  return{apiVersion:1,pok:{version:string(value.pok.version,'PoK 버전'),sourceCommit:string(value.pok.sourceCommit,'PoK 소스 커밋',/^[a-f0-9]{7,64}$/),sourceDigest:digest(value.pok.sourceDigest,'PoK 소스 해시')},pob:{commit:string(value.pob.commit,'PoB 커밋',/^[a-f0-9]{40}$/),sourceDigest:digest(value.pob.sourceDigest,'PoB 소스 해시')},kb:{manifestSha256:digest(value.kb.manifestSha256,'KB manifest 해시'),contentSha256:digest(value.kb.contentSha256,'KB 내용 해시'),patch:string(value.kb.patch,'KB 패치')},capabilities:{computeXml:flag(value.capabilities.computeXml,'computeXml'),renderItem:flag(value.capabilities.renderItem,'renderItem'),catalogExport:flag(value.capabilities.catalogExport,'catalogExport')}};
}

export function validatePokArtifactRef(value: unknown): PokArtifactRef {
  if (!isRecord(value)) throw new Error('PoK 산출물 참조가 올바르지 않습니다.');
  const keys = Object.keys(value);
  if (keys.some(key => !['artifact_id', 'name', 'sha256', 'media_type'].includes(key))) throw new Error('PoK 산출물 참조에 알 수 없는 필드가 있습니다.');
  const result: PokArtifactRef = {
    artifact_id: string(value.artifact_id, 'PoK 산출물 ID'),
    name: string(value.name, 'PoK 산출물 이름'),
    sha256: string(value.sha256, 'PoK 산출물 해시', shaPattern),
  };
  if (value.media_type !== undefined) result.media_type = string(value.media_type, 'PoK 산출물 미디어 형식');
  return result;
}

export function validatePokDocumentCandidate(value: unknown): PokDocumentCandidate {
  if (!isRecord(value)) throw new Error('PoK 문서 후보 근거가 올바르지 않습니다.');
  const result: PokDocumentCandidate = {
    xmlRef: validatePokArtifactRef(value.xmlRef ?? value.xml_ref),
    xmlRevision: string(value.xmlRevision ?? value.xml_revision, 'PoK XML 리비전', shaPattern),
  };
  const parent = value.parentRevision ?? value.parent_revision;
  const manifest = value.manifestSha256 ?? value.manifest_sha256;
  if (parent !== undefined) result.parentRevision = string(parent, 'PoK 부모 XML 리비전', shaPattern);
  if (manifest !== undefined) result.manifestSha256 = string(manifest, 'PoK 문서 manifest 해시', shaPattern);
  return result;
}

export function validatePokDocumentMeasurementRef(value: unknown): PokDocumentMeasurementRef {
  if (!isRecord(value) || value.format !== 'pok.document-measurement-ref.v1') throw new Error('PoK 측정 참조가 올바르지 않습니다.');
  return {
    format: 'pok.document-measurement-ref.v1',
    artifact_id: string(value.artifact_id, 'PoK 측정 산출물 ID'),
    sha256: string(value.sha256, 'PoK 측정 해시', shaPattern),
    manifest_sha256: string(value.manifest_sha256, 'PoK 측정 manifest 해시', shaPattern),
  };
}

export function validatePokExecutionRef(value: unknown): PokExecutionRef {
  if (!isRecord(value) || value.format !== 'pok.execution-ref.v1') throw new Error('PoK 실행 참조가 올바르지 않습니다.');
  return {
    format: 'pok.execution-ref.v1',
    server_instance: string(value.server_instance, 'PoK 서버 인스턴스', requestPattern),
    request_id: string(value.request_id, 'PoK 실행 요청 ID', requestPattern),
  };
}

export function validatePokStoredResultRef(value: unknown): PokStoredResultRef {
  if (!isRecord(value)) throw new Error('PoK 저장 결과 참조가 올바르지 않습니다.');
  return {
    $pok_result: string(value.$pok_result, 'PoK 저장 결과 ID', rawShaPattern),
    path: string(value.path, 'PoK 저장 결과 경로', /^\//),
  };
}

export function validatePokStoredResultNotice(value: unknown): PokStoredResultNotice | undefined {
  if (!isRecord(value) || value.stored_tool_result !== true) return undefined;
  const notice: PokStoredResultNotice = {
    stored_tool_result: true,
    result_ref: validatePokStoredResultRef(value.result_ref),
    payload_sha256: string(value.payload_sha256, 'PoK 저장 payload 해시', rawShaPattern),
    result_sha256: string(value.result_sha256, 'PoK 저장 결과 해시', rawShaPattern),
    result_bytes: Number(value.result_bytes),
  };
  if (!Number.isSafeInteger(notice.result_bytes) || notice.result_bytes < 0 || notice.payload_sha256 !== notice.result_ref.$pok_result) {
    throw new Error('PoK 저장 결과 크기 또는 식별자가 올바르지 않습니다.');
  }
  if (value.normalization !== undefined) notice.normalization = value.normalization;
  return notice;
}

export function validatePokBridgeErrorEnvelope(value: unknown): PokBridgeErrorEnvelope | undefined {
  const candidate = isRecord(value) && isRecord(value.error) ? value.error : value;
  if (!isRecord(candidate) || candidate.format !== POK_UI_BRIDGE_ERROR_FORMAT) return undefined;
  if (!POK_UI_BRIDGE_ERROR_CODES.includes(candidate.code as PokBridgeErrorCode)) throw new Error('PoK UI 브리지 오류 코드가 올바르지 않습니다.');
  const result: PokBridgeErrorEnvelope = {
    format: POK_UI_BRIDGE_ERROR_FORMAT,
    code: candidate.code as PokBridgeErrorCode,
    message: string(candidate.message, 'PoK UI 브리지 오류 메시지'),
  };
  if (candidate.details !== undefined) result.details = candidate.details;
  if (candidate.recoverable !== undefined) {
    if (typeof candidate.recoverable !== 'boolean') throw new Error('PoK UI 브리지 복구 가능 여부가 올바르지 않습니다.');
    result.recoverable = candidate.recoverable;
  }
  if (candidate.execution_ref !== undefined) result.execution_ref = validatePokExecutionRef(candidate.execution_ref);
  return result;
}

export function validatePokProposalBridgeBinding(value: unknown): PokProposalBridgeBinding {
  if (!isRecord(value)) throw new Error('PoK 제안 근거가 올바르지 않습니다.');
  const result: PokProposalBridgeBinding = {
    identity: validatePokBridgeIdentity(value.identity),
    candidate: validatePokDocumentCandidate(value.candidate),
  };
  if (value.measurement !== undefined) {
    if (!isRecord(value.measurement)) throw new Error('PoK 제안 측정 근거가 올바르지 않습니다.');
    result.measurement = {
      ref: validatePokDocumentMeasurementRef(value.measurement.ref),
      xmlRevision: string(value.measurement.xmlRevision, 'PoK 측정 XML 리비전', shaPattern),
    };
    if (result.measurement.xmlRevision !== result.candidate.xmlRevision) throw new Error('PoK 측정 근거의 XML 리비전이 후보와 다릅니다.');
  }
  if (value.executionRef !== undefined) result.executionRef = validatePokExecutionRef(value.executionRef);
  if (value.resultRef !== undefined) result.resultRef = validatePokStoredResultRef(value.resultRef);
  return result;
}
