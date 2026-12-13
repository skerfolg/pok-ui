import { contextBridge, ipcRenderer } from 'electron';
import type { AgentEvent, ConnectionInfo, DesktopApi } from '../shared/contracts';

const api:DesktopApi={
  platform:process.platform,
  windowChrome:true,
  loadState:()=>ipcRenderer.invoke('pok:load-state'),
  loadPassiveTree:version=>ipcRenderer.invoke('pok:load-passive-tree',version),
  saveState:state=>ipcRenderer.invoke('pok:save-state',state),
  importBuild:()=>ipcRenderer.invoke('pok:import-build'),
  saveBuild:(build,saveAs)=>ipcRenderer.invoke('pok:save-build',build,saveAs),
  exportBuild:(build,format)=>ipcRenderer.invoke('pok:export-build',build,format),
  connectPok:settings=>ipcRenderer.invoke('pok:connect',settings),
  getPokConnection:()=>ipcRenderer.invoke('pok:connection'),
  onPokConnection:listener=>{
    const handler=(_event:Electron.IpcRendererEvent,connection:ConnectionInfo)=>listener(connection);
    ipcRenderer.on('pok:connection',handler);
    return()=>ipcRenderer.removeListener('pok:connection',handler);
  },
  callPok:(name,args)=>ipcRenderer.invoke('pok:call',name,args),
  getItemArtIndex:()=>ipcRenderer.invoke('pok:item-art-index'),
  getDataBundleInfo:()=>ipcRenderer.invoke('pok:data-bundle-info'),
  onPobRuntimeInvalidated:listener=>{const handler=()=>listener();ipcRenderer.on('pok:pob-runtime-invalidated',handler);return()=>ipcRenderer.removeListener('pok:pob-runtime-invalidated',handler);},
  getPobRuntimeInfo:()=>ipcRenderer.invoke('pok:pob-runtime-info'),
  inspectBuild:request=>ipcRenderer.invoke('pok:inspect-build',request),
  readCalcs:request=>ipcRenderer.invoke('pok:read-calcs',request),
  itemTooltip:request=>ipcRenderer.invoke('pok:item-tooltip',request),
  readParty:request=>ipcRenderer.invoke('pok:read-party',request),
  readLoadouts:request=>ipcRenderer.invoke('pok:read-loadouts',request),
  copyText:text=>ipcRenderer.invoke('pok:copy-text',text),
  editTree:request=>ipcRenderer.invoke('pok:edit-tree',request),
  openTradeSearch:url=>ipcRenderer.invoke('pok:open-trade-search',url),
  itemControls:request=>ipcRenderer.invoke('pok:item-controls',request),
  cancelPobRequest:id=>ipcRenderer.invoke('pok:cancel-pob-request',id),
  equipment:request=>ipcRenderer.invoke('pok:equipment',request),
  queryPobCatalog:query=>ipcRenderer.invoke('pok:query-pob-catalog',query),
  getPobCatalogEntry:(type,id)=>ipcRenderer.invoke('pok:get-pob-catalog-entry',type,id),
  renderPobItem:request=>ipcRenderer.invoke('pok:render-pob-item',request),
  computeBuild:(build,scope)=>ipcRenderer.invoke('pok:compute',build,scope),
  applyBuildProposal:proposalId=>ipcRenderer.invoke('pok:apply-build-proposal',proposalId),
  dismissBuildProposal:proposalId=>ipcRenderer.invoke('pok:dismiss-build-proposal',proposalId),
  sendChat:request=>ipcRenderer.invoke('pok:send-chat',request),
  listAgentModels:()=>ipcRenderer.invoke('pok:agent-models'),
  pickChatImages:()=>ipcRenderer.invoke('pok:pick-chat-images'),
  addChatImage:image=>ipcRenderer.invoke('pok:add-chat-image',image),
  chatImageUrl:id=>'pok-image://attachment/'+encodeURIComponent(id),
  answerAgentQuestion:(id,answers)=>ipcRenderer.invoke('pok:answer-agent-question',id,answers),
  cancelChat:chatId=>ipcRenderer.invoke('pok:cancel-chat',chatId),
  resolveApproval:(requestId,decision)=>ipcRenderer.invoke('pok:resolve-approval',requestId,decision),
  onAgentEvent:listener=>{
    const handler=(_event:Electron.IpcRendererEvent,event:AgentEvent)=>listener(event);
    ipcRenderer.on('pok:agent-event',handler);
    return()=>ipcRenderer.removeListener('pok:agent-event',handler);
  },
  openDataFolder:()=>ipcRenderer.invoke('pok:open-data'),
  selectPath:kind=>ipcRenderer.invoke('pok:select-path',kind)
};
contextBridge.exposeInMainWorld('pok',Object.freeze(api));
