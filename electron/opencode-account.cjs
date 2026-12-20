const fs = require('node:fs/promises');
const path = require('node:path');
const goDefaults = require('../core/opencode-go-models.json').defaults;

function createOpenCodeAccount({ safeStorage, statePath, readJson, writeJson, isGoBase, baseUrl, fileName = 'opencode-go.json', envKey, provider = 'go' }) {
  const file = statePath(fileName);
  const read = () => readJson(file, null);
  let pending = Promise.resolve();
  const modify = action => {
    const update = pending.catch(() => {}).then(action);
    pending = update;
    return update;
  };

  function modelPreference(ai) {
    if (!ai?.enabled || !isGoBase(ai.baseUrl)) return null;
    return {
      model: typeof ai.model === 'string' ? ai.model : '',
      modelList: Array.isArray(ai.modelList) ? ai.modelList : [],
    };
  }

  // Only model IDs and aliases cross works. Never import an endpoint, credentials,
  // the active writing model, an effort, a budget or a writer assignment.
  function catalogue(settings) {
    const ai = isGoBase(settings?.ai?.baseUrl) ? settings.ai : settings?.modelProviderProfiles?.[provider];
    if (!ai?.enabled || !isGoBase(ai.baseUrl) || settings.disabledModelProviders?.includes(provider)) return;
    const ids = provider === 'go' ? settings.goModelIds ?? goDefaults : ai.modelList;
    const names = provider === 'go' ? settings.goModelNames : ai.modelNames;
    const valid = id => typeof id === 'string' && /^[^\s\x00-\x1f\x7f]{1,200}$/u.test(id);
    const modelList = [...new Set([...(Array.isArray(ids) ? ids : []), ai.model].filter(valid))].slice(0,300);
    if (!modelList.length) return;
    const modelNames = Object.fromEntries(modelList.flatMap(id=>{
      const alias = names && Object.hasOwn(names,id) ? names[id] : null;
      return typeof alias==='string' && /^[^\x00-\x1f\x7f]{1,80}$/u.test(alias) ? [[id,alias]] : [];
    }));
    return {model:modelList.includes(ai.model)?ai.model:modelList[0],modelList,modelNames};
  }

  return {
    baseUrl,
    async sharedCatalogue(settings, works) {
      return modify(async()=>{
        const account = await read();
        if (!account?.encryptedKey) return null;
        if (account.catalogue) return account.catalogue;
        let initial = catalogue(settings);
        // One-time import for older accounts. A registered work may have an
        // inactive cloud profile while its host uses a subscription.
        for (const work of works) {
          if (!/^work_[a-f0-9-]+$/.test(work.id)) continue;
          const project = await readJson(path.join(work.root,'_创作管理','project.json'),null).catch(()=>null);
          if (project?.id !== work.id) continue;
          const other = catalogue(project.settings);
          if (!other) continue;
          if (!initial) initial=other;
          else {
            initial.modelList=[...new Set([...initial.modelList,...other.modelList])].slice(0,300);
            initial.modelNames={...other.modelNames,...initial.modelNames};
          }
        }
        if (!initial && account.modelPreference) {
          const {model,modelList,modelNames}=account.modelPreference;
          initial=catalogue({ai:{model,modelList,modelNames,enabled:true,baseUrl},
            ...(provider==='go'&&modelList?.length?{goModelIds:modelList,goModelNames:modelNames}:{})});
        }
        if (!initial) return null;
        await writeJson(file,{...account,catalogue:initial});
        return initial;
      });
    },
    saveCatalogue(settings) {
      return modify(async()=>{
        const account=await read(), next=catalogue(settings);
        if (account?.encryptedKey && next && JSON.stringify(account.catalogue)!==JSON.stringify(next))
          await writeJson(file,{...account,catalogue:next});
      });
    },
    async getKey() {
      const account = await read();
      return account?.encryptedKey
        ? safeStorage.decryptString(Buffer.from(account.encryptedKey, 'base64'))
        : envKey?.() || '';
    },
    migrate(works) {
      return modify(async () => {
        const existing = await read();
        if (existing || !safeStorage.isEncryptionAvailable()) return existing;
        for (const work of works) {
          if (!/^work_[a-f0-9-]+$/.test(work.id)) continue;
          let encrypted;
          try {
            encrypted = await fs.readFile(statePath(`model-key-${work.id}.encrypted`));
            if (!safeStorage.decryptString(encrypted)) continue;
          } catch {
            continue;
          }
          const project = await readJson(path.join(work.root, '_创作管理', 'project.json'), null).catch(() => null);
          const account = { encryptedKey: encrypted.toString('base64'), modelPreference: modelPreference(project?.settings?.ai) };
          await writeJson(file, account);
          return account;
        }
        return null;
      });
    },
    setKey(key) {
      if (typeof key !== 'string' || key.length > 10000) throw new Error('密钥格式无效');
      return modify(async () => {
        if (key && !safeStorage.isEncryptionAvailable()) throw new Error('系统加密服务不可用，密钥未保存');
        const account = await read();
        const encryptedKey = key ? safeStorage.encryptString(key).toString('base64') : null;
        await writeJson(file, { ...account, encryptedKey });
      });
    },
    rememberModel(ai) {
      const preference = modelPreference(ai);
      if (!preference) return Promise.resolve();
      return modify(async () => {
        const account = await read();
        if (account?.encryptedKey && (preference.model || !account.modelPreference?.model)) {
          if (JSON.stringify(account.modelPreference) !== JSON.stringify(preference)) {
            await writeJson(file, { ...account, modelPreference: preference });
          }
        }
      });
    },
  };
}

function sharedProfilePatch(settings, provider, baseUrl, shared) {
  if (!shared?.modelList?.length || settings.disabledModelProviders?.includes(provider)) return null;
  const active=settings.ai?.baseUrl===baseUrl;
  const existing=active?settings.ai:settings.modelProviderProfiles?.[provider];
  if (existing && (!existing.enabled || existing.baseUrl!==baseUrl)) return null;
  const go=provider==='go';
  const ids=go ? settings.goModelIds ?? (existing ? goDefaults : []) : existing?.modelList || [];
  const names=go ? settings.goModelNames : existing?.modelNames;
  const modelList=[...new Set([...ids,existing?.model,...shared.modelList].filter(Boolean))].slice(0,300);
  const modelNames=Object.fromEntries(modelList.flatMap(id=>{
    const source=names && Object.hasOwn(names,id)?names:shared.modelNames;
    return source && Object.hasOwn(source,id) ? [[id,source[id]]] : [];
  }));
  if (existing && modelList.every(id=>ids.includes(id)) &&
      Object.keys(modelNames).every(id=>names?.[id]===modelNames[id])) return null;
  const model=existing?.model || shared.model;
  const ai={...existing,enabled:true,baseUrl,model,modelList:go?existing?.modelList||[]:modelList,modelNames:go?{}:modelNames};
  return {ai, modelProvider:{id:provider,action:'save',activate:active,standby:true},
    ...(go?{goModelIds:modelList,goModelNames:modelNames}:{})};
}

module.exports = { createOpenCodeAccount, sharedProfilePatch };
