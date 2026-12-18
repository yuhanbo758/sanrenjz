(() => {
    window.createAISettings=({el,refresh,cli,initialized})=>{
        const pane=document.getElementById('merge-ai');
        const find=id=>document.getElementById('ai-settings-'+id);
        const engine=el('engine'),model=el('model');
        pane.innerHTML=
            '<div class="settings-page-header"><h2>AI</h2><div class="setting-description">操作助手、AI 与工作流共用以下选择。每个引擎分别记住上次使用的模型。</div></div>'+
            '<section class="settings-card" id="ai-settings-defaults">'+
                '<div class="ai-defaults"><label>默认引擎<select id="ai-settings-engine"></select></label>'+
                '<label>默认模型<select id="ai-settings-model"></select></label></div>'+
                '<p id="ai-settings-help" class="setting-description"></p>'+
                '<div class="ai-cli-row"><strong id="ai-settings-cli"></strong><span id="ai-settings-version"></span>'+
                '<button type="button" id="ai-settings-refresh">重新检测</button><button type="button" id="ai-settings-connect" hidden>读取已连接模型</button><button type="button" id="ai-settings-install" hidden>一键安装</button></div>'+
                '<details id="ai-settings-login" hidden><summary>查看登录命令</summary><div class="ai-cli-row"><code id="ai-settings-command"></code><button type="button" id="ai-settings-copy">复制登录命令</button></div></details>'+
                '<div class="setting-description">优先使用本机已安装的 CLI。需要登录时，将命令粘贴到终端执行。共享 API 模型使用供应商密钥。</div>'+
                '<p id="ai-settings-state" role="status"></p>'+
            '</section>'+
            '<section class="settings-card" id="ai-settings-shared">'+
                '<div id="ai-settings-note" role="status"></div><div id="ai-settings-catalog"></div>'+
                '<div id="ai-settings-plugin-defaults" hidden><p class="setting-description">以下默认值供使用共享目录的 AI 插件读取，插件也可单独指定模型。</p>'+
                '<div class="ai-defaults"><label>共享文本模型<select id="ai-settings-text"></select></label>'+
                '<label>共享视觉模型<select id="ai-settings-vision"></select></label></div></div>'+
            '</section>';
        const engineChoice=find('engine'),modelChoice=find('model'),catalog=find('catalog');
        engineChoice.replaceChildren(...Array.from(engine.options,opt=>opt.cloneNode(true)));
        const notify=message=>{find('note').textContent=message;};
        let manager,opened=false,loading=false,baseline;
        const sync=()=>{
            if (!opened) return;
            const locked=engine.disabled||loading;
            engineChoice.value=engine.value;
            engineChoice.disabled=locked;
            modelChoice.replaceChildren(...Array.from(model.options,opt=>opt.cloneNode(true)));
            modelChoice.value=model.value;
            if (!modelChoice.options.length) modelChoice.add(new Option('正在读取模型…',''));
            modelChoice.disabled=locked||!model.options.length;
            find('help').textContent=engine.value==='codex'?'可跟随 Codex 登录默认模型、指定本机目录中的模型，或选择共享的 Responses 模型。':
                '可选共享文本模型，或读取本机 OpenCode 已连接的模型。读取不会修改共享供应商。';
            find('cli').textContent=engine.selectedOptions[0].textContent;
            const info=cli();
            find('command').textContent=info?.login||'';
            find('login').hidden=!info?.login;
            find('version').textContent=info?.version?[info.source,info.version].filter(Boolean).join(' · '):info?'未找到 CLI':'尚未检测';
            find('install').hidden=!!info?.version||!info?.available;
            find('install').textContent='一键安装 '+(info?.installVersion||'');
            find('connect').hidden=engine.value!=='opencode'||!info?.version;
            find('connect').disabled=find('install').disabled=find('refresh').disabled=locked;
            find('state').textContent=el('status').textContent;
            find('shared').inert=locked;
        };
        new MutationObserver(()=>{if (opened) find('state').textContent=el('status').textContent;})
            .observe(el('status'),{childList:true,characterData:true,subtree:true});
        for (const [control,source] of [[engineChoice,engine],[modelChoice,model]]) {
            control.onchange=()=>{
                if (!source.disabled&&source.value!==control.value) {
                    source.value=control.value;
                    source.dispatchEvent(new Event('change',{bubbles:true}));
                }
                sync();
            };
        }
        find('copy').onclick=()=>{
            require('electron').clipboard.writeText(find('command').textContent);
            find('state').textContent='已复制登录命令。';
        };
        find('install').onclick=()=>refresh('install');
        find('connect').onclick=()=>refresh('models');
        find('refresh').onclick=()=>refresh();
        // 直接使用插件的共享目录和密钥接口，主程序只保存模型选择，不复制供应商资料。
        function createCatalog() {
            // 安装态的插件运行时随 extraResources 放在 ASAR 外。
            const path=require('path');
            const packaged=path.join(process.resourcesPath,'app','plugin_runtime');
            const folder=require('fs').existsSync(path.join(packaged,'ai-runtime.js'))?packaged:
                path.join(avatarDocumentDirectory,'app','plugin_runtime');
            require(path.join(folder,'ai-provider-manager.js'));
            const runtime=require(path.join(folder,'ai-runtime.js'));
            const api=runtime.createAiRuntime('AI 共享配置中心');
            const read=()=>api.storage.get('runtime-config');
            function sharedDefaults(config) {
                find('plugin-defaults').hidden=!config.providers.length;
                for (const capability of ['text','vision']) {
                    const select=find(capability),saved=config.selections?.[capability];
                    select.replaceChildren(new Option('未设置',''));
                    for (const provider of config.providers) {
                        for (const m of provider.models||[]) {
                            if (!m.capabilities?.includes(capability)) continue;
                            const opt=new Option((provider.name||provider.id)+' / '+(m.label||m.id),
                                JSON.stringify({providerId:provider.id,modelId:m.id}));
                            select.add(opt);
                            if (provider.id===saved?.providerId&&m.id===saved.modelId) select.value=opt.value;
                        }
                    }
                    if (!select.value&&saved) select.options[0].textContent='原模型不可用，请重选';
                    select.disabled=select.options.length===1;
                    select.options[0].disabled=true;
                    select.onchange=async()=>{
                        const selections={...config.selections,[capability]:JSON.parse(select.value)};
                        find('shared').inert=true;
                        try {
                            await adapter.saveConfig({...config,selections});
                            await manager.refresh();
                            notify('共享默认模型已保存。');
                        } catch(e) {sharedDefaults(config);notify(e.message);}
                        finally {sync();}
                    };
                }
            }
            const adapter={...api,
                async getConfig() {
                    const raw=await read();
                    if (raw&&(raw.schemaVersion!==1||!Array.isArray(raw.providers))) throw Error('共享目录格式异常，未覆盖原记录。');
                    baseline=JSON.stringify(raw);
                    const config=runtime.normalizeConfig(raw||{providers:[],selections:{}});
                    sharedDefaults(config);
                    return config;
                },
                async saveConfig(value) {
                    // 防止其他插件刚保存的目录被长时间打开的旧表单覆盖。
                    if (JSON.stringify(await read())!==baseline) throw Error('共享目录已更新，请重新打开设置再编辑。');
                    const next={...runtime.normalizeConfig(value),schemaVersion:1};
                    if (!await api.storage.set('runtime-config',next)) throw Error('共享目录保存失败，请检查配置目录权限。');
                    baseline=JSON.stringify(next);
                    return next;
                }
            };
            const instance=window.AIProviderManager.create(adapter,{
                embedded:true,drawer:'#ai-settings-catalog',before:'#ai-settings-no-picker',overlay:'#ai-settings-no-overlay',
                notify,onCatalogChange:()=>refresh()
            });
            catalog.querySelector('h2').textContent='共享供应商';
            catalog.querySelector('[data-ai-key]').autocomplete='off';
            catalog.querySelector('[data-ai-add]').title='在本机添加共享供应商和模型';
            catalog.querySelector('[data-ai-form]').hidden=true;
            return instance;
        }
        async function open() {
            if (opened) {sync();return;}
            opened=true;loading=true;notify('');sync();
            try {
                if (initialized()) await refresh();
                else await window.studio.open();
                if (!opened) return;
                if (!manager) {
                    manager=createCatalog();
                    await manager.ready;
                } else await manager.refresh();
            } catch(e) {
                notify(e.message||'读取共享供应商失败。');
                manager=null;
            } finally {loading=false;sync();}
        }
        function close() {
            if (!opened) return;
            opened=false;
            manager?.reset();
            const key=catalog.querySelector('[data-ai-key]');
            if (key) key.value='';
        }
        return {open,close,sync};
    };
})();
