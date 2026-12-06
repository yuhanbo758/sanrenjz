const assert = require('assert');
const path = require('path');
const { app, BrowserWindow } = require('electron');

if (!process.env.SPEECH_INPUT_TEST_ROOT) throw new Error('请通过 speech-input-isolated.test.cjs 启动隔离测试');
app.setPath('userData', path.join(process.env.SPEECH_INPUT_TEST_ROOT, 'userData'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
    let window;
    try {
        const plugin = process.env.SPEECH_INPUT_PLUGIN_DIR || path.join(__dirname, '..', 'app', 'software', 'sanrenjz-tools-speech_input');
        window = new BrowserWindow({
            show: false, width: 800, height: 720,
            webPreferences: { preload: path.join(__dirname, 'speech-input-electron-preload.js'), nodeIntegration: true, contextIsolation: false, webSecurity: false }
        });
        const errors = [];
        window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
        await window.loadFile(path.join(plugin, 'index.html'));
        const result = await window.webContents.executeJavaScript(`(async () => {
            callGemini = async () => '测试转写文本';
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
            window.MediaRecorder = class {
                constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
                start() { this.state = 'recording'; }
                stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['audio']) }); this.onstop(); }
            };
            const click = id => document.getElementById(id).click();
            click('record-toggle-btn');
            for (let i = 0; i < 30 && !isRecording; i++) await new Promise(resolve => setTimeout(resolve, 10));
            const started = isRecording && document.getElementById('record-cancel-btn').disabled === false;
            click('record-cancel-btn');
            const cancelled = !isRecording && __speechTest.inserts.length === 0;
            click('record-toggle-btn');
            for (let i = 0; i < 30 && !isRecording; i++) await new Promise(resolve => setTimeout(resolve, 10));
            click('record-toggle-btn');
            for (let i = 0; i < 30 && isProcessing; i++) await new Promise(resolve => setTimeout(resolve, 10));
            const manual = document.getElementById('workspace-result').value;
            const noAutoInsert = __speechTest.inserts.length === 0;
            document.getElementById('workspace-result').value = '校对后内容';
            document.getElementById('workspace-result').dispatchEvent(new Event('input'));
            click('result-copy-btn');
            click('result-insert-btn');
            await new Promise(resolve => setTimeout(resolve, 10));
            const edited = __speechTest.copies[0] === '校对后内容' && __speechTest.inserts[0] === '校对后内容';
            click('result-clear-btn');
            const file = new File(['audio'], 'recording.webm', { type: 'audio/webm' });
            const drop = new Event('drop', { bubbles: true, cancelable: true });
            Object.defineProperty(drop, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
            document.dispatchEvent(drop);
            for (let i = 0; i < 30 && !document.getElementById('workspace-result').value; i++) await new Promise(resolve => setTimeout(resolve, 10));
            const imported = document.getElementById('workspace-result').value;
            click('result-clear-btn');
            const cleared = document.getElementById('workspace-result').value === '';
            const autoInsertOption = document.getElementById('workspace-auto-insert');
            autoInsertOption.checked = true;
            autoInsertOption.dispatchEvent(new Event('change'));
            const optionSaved = __speechTest.storage.get('settings').workspaceAutoInsert === true;
            onRightCtrlDown();
            for (let i = 0; i < 30 && !isRecording; i++) await new Promise(resolve => setTimeout(resolve, 10));
            onRightCtrlUp();
            for (let i = 0; i < 30 && __speechTest.inserts.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
            const hotkeyInserted = __speechTest.inserts[1] === '测试转写文本';
            const sharedModels = await window.electronAPI.sharedAi.listModels();
            await refreshSharedModels();
            const sharedChoice = document.getElementById('shared-speech-model');
            const sharedVisible = sharedChoice.options.length === 1 && sharedChoice.options[0].textContent.includes('GPT-6 Sol');
            document.getElementById('model-select').value = 'shared-model';
            document.getElementById('shared-asr-source').value = 'gemini';
            updateModelVisibility();
            const sharedPanelVisible = getComputedStyle(document.getElementById('shared-model-config')).display !== 'none';
            window.alert = () => {};
            click('save-settings-btn');
            const savedShared = __speechTest.storage.get('settings');
            const sharedSaved = savedShared.model === 'shared-model' && savedShared.sharedAsrSource === 'gemini'
                && savedShared.sharedSpeechSelection?.modelId === 'gpt-6-sol';
            await processAudio(new Blob(['audio'], { type: 'audio/webm' }), { autoInsert: false });
            const sharedResult = document.getElementById('workspace-result').value;
            const sharedTextOnly = __speechTest.sharedCalls.length === 1 && __speechTest.sharedCalls[0].text === '测试转写文本';
            const sourcePanels = { openai: 'openai-config', 'openai-compatible': 'openai-compatible-config', gemini: 'gemini-config', qwen: 'qwen-config', siliconflow: 'siliconflow-config' };
            const sourcesVisible = Object.entries(sourcePanels).every(([source, panel]) => {
                document.getElementById('shared-asr-source').value = source;
                document.getElementById('shared-asr-source').dispatchEvent(new Event('change'));
                return Object.values(sourcePanels).every(id => (getComputedStyle(document.getElementById(id)).display !== 'none') === (id === panel));
            });
            document.getElementById('shared-asr-source').value = 'openai-compatible';
            document.getElementById('shared-asr-source').dispatchEvent(new Event('change'));
            const missingVisible = document.getElementById('shared-asr-status').textContent.includes('API 地址');
            click('save-settings-btn');
            let microphoneRequests = 0;
            const getUserMedia = navigator.mediaDevices.getUserMedia;
            navigator.mediaDevices.getUserMedia = async () => { microphoneRequests++; return getUserMedia(); };
            const beforeMissingCalls = __speechTest.sharedCalls.length;
            await startRecording('manual');
            await processAudio(new Blob(['audio'], { type: 'audio/webm' }), { autoInsert: false });
            const missingBlocked = !isRecording && microphoneRequests === 0 && __speechTest.sharedCalls.length === beforeMissingCalls
                && __speechTest.audioCalls.length === 0 && document.getElementById('workspace-status').textContent.includes('API 地址');
            navigator.mediaDevices.getUserMedia = getUserMedia;
            document.getElementById('openai-compatible-url').value = 'https://api.openai.com/v1';
            document.getElementById('openai-compatible-key').value = 'test-audio-key';
            document.getElementById('openai-compatible-audio-model').value = 'gpt-transcribe';
            document.getElementById('openai-compatible-audio-model').dispatchEvent(new Event('input'));
            const filledVisible = document.getElementById('shared-asr-status').textContent.includes('已填写');
            click('save-settings-btn');
            await processAudio(new Blob(['audio'], { type: 'audio/webm' }), { autoInsert: false });
            const compatibleFlow = __speechTest.audioCalls.length === 1 && __speechTest.audioCalls[0].model === 'gpt-transcribe'
                && __speechTest.sharedCalls.at(-1).text === 'OpenAI 转写文本'
                && document.getElementById('workspace-result').value === '共享处理：OpenAI 转写文本';
            document.getElementById('model-select').value = 'openai';
            document.getElementById('model-select').dispatchEvent(new Event('change'));
            const openaiVisible = getComputedStyle(document.getElementById('openai-config')).display !== 'none'
                && getComputedStyle(document.getElementById('openai-compatible-config')).display === 'none'
                && document.getElementById('openai-asr-model').value === 'gpt-transcribe';
            click('save-settings-btn');
            await processAudio(new Blob(['audio'], { type: 'audio/webm' }), { autoInsert: false });
            const nativeMissingBlocked = __speechTest.openaiCalls.length === 0
                && document.getElementById('workspace-status').textContent.includes('OpenAI API Key');
            document.getElementById('openai-api-key').value = 'fixture-native-key';
            __speechTest.failOpenAIKeySave = true;
            click('save-settings-btn');
            for (let i = 0; i < 30 && document.getElementById('save-settings-btn').disabled; i++) await new Promise(resolve => setTimeout(resolve, 10));
            const failedKeyRetained = document.getElementById('openai-api-key').value === 'fixture-native-key'
                && !__speechTest.savedOpenAIKey && !document.getElementById('save-settings-btn').disabled;
            __speechTest.failOpenAIKeySave = false;
            click('save-settings-btn');
            for (let i = 0; i < 30 && !__speechTest.savedOpenAIKey; i++) await new Promise(resolve => setTimeout(resolve, 10));
            for (let i = 0; i < 30 && document.getElementById('save-settings-btn').disabled; i++) await new Promise(resolve => setTimeout(resolve, 10));
            const nativeSaved = __speechTest.storage.get('settings').model === 'openai'
                && __speechTest.storage.get('settings').openaiAsrModel === 'gpt-transcribe'
                && document.getElementById('openai-api-key').value === ''
                && !JSON.stringify(Array.from(__speechTest.storage.values())).includes('fixture-native-key');
            await processAudio(new Blob(['audio'], { type: 'audio/webm' }), { autoInsert: false });
            const nativeFlow = __speechTest.openaiCalls.length === 1 && __speechTest.openaiCalls[0].model === 'gpt-transcribe'
                && !Object.hasOwn(__speechTest.openaiCalls[0], 'apiKey')
                && document.getElementById('workspace-result').value === 'OpenAI 官方转写文本';
            document.getElementById('model-select').value = 'shared-model';
            document.getElementById('shared-asr-source').value = 'openai';
            updateModelVisibility();
            click('save-settings-btn');
            await processAudio(new Blob(['audio'], { type: 'audio/webm' }), { autoInsert: false });
            const nativeSharedFlow = __speechTest.openaiCalls.length === 2 && __speechTest.savedOpenAIKey === 'fixture-native-key'
                && __speechTest.sharedCalls.at(-1).text === 'OpenAI 官方转写文本'
                && document.getElementById('workspace-result').value === '共享处理：OpenAI 官方转写文本';
            // 恢复后继续验证旧共享设置迁移及键盘钩子，避免配置用例影响后续测试。
            __speechTest.storage.set('settings', savedShared);
            document.getElementById('shared-asr-source').value = 'gemini';
            const obsolete = { ...__speechTest.storage.get('settings'), model: 'shared-audio' };
            __speechTest.storage.set('settings', obsolete);
            await refreshSharedModels(obsolete);
            const migrated = __speechTest.storage.get('settings').model === 'shared-model'
                && __speechTest.storage.get('settings').sharedSpeechSelection.modelId === 'gpt-6-sol';
            const beforeOverflowCalls = __speechTest.sharedCalls.length;
            onRightCtrlDown();
            for (let i = 0; i < 30 && !isRecording; i++) await new Promise(resolve => setTimeout(resolve, 10));
            __speechTest.hook.stdout.emit('data', 'HOOK_OUTPUT_OVERFLOW\\n');
            const overflowCancelled = !isRecording && !isRightCtrlDown && recordingCancelled
                && __speechTest.sharedCalls.length === beforeOverflowCalls;
            const oldHook = __speechTest.hook;
            keyboardHookProcess = null;
            startRightCtrlHook();
            const newHook = __speechTest.hook;
            oldHook.emit('exit', 0);
            const staleExitSafe = keyboardHookProcess === newHook;
            const bg = getComputedStyle(document.body).backgroundColor;
            return { started, cancelled, manual, noAutoInsert, edited, imported, cleared, optionSaved, hotkeyInserted,
                sharedVisible, sharedPanelVisible, sharedSaved, sharedResult, sharedTextOnly, sourcesVisible, missingVisible, missingBlocked, filledVisible, compatibleFlow, migrated, overflowCancelled, staleExitSafe,
                openaiVisible, nativeMissingBlocked, failedKeyRetained, nativeSaved, nativeFlow, nativeSharedFlow,
                sharedCount: sharedModels.length, bg };
        })()`);
        assert(result.started && result.cancelled && result.noAutoInsert && result.edited && result.cleared && result.optionSaved && result.hotkeyInserted
            && result.sharedVisible && result.sharedPanelVisible && result.sharedSaved && result.sharedTextOnly && result.migrated
            && result.sourcesVisible && result.missingVisible && result.missingBlocked && result.filledVisible && result.compatibleFlow
            && result.openaiVisible && result.nativeMissingBlocked && result.failedKeyRetained && result.nativeSaved && result.nativeFlow && result.nativeSharedFlow
            && result.overflowCancelled && result.staleExitSafe, JSON.stringify(result));
        assert.strictEqual(result.manual, '测试转写文本');
        assert.strictEqual(result.imported, '测试转写文本');
        assert.strictEqual(result.sharedResult, '共享处理：测试转写文本');
        assert.strictEqual(result.bg, 'rgb(255, 255, 255)');
        const taskScene = await window.webContents.executeJavaScript(`(async () => {
            const storage = __speechTest.storage;
            const id = 'ai-task-assignment';
            const oldScene = { id: 'existing-scene', name: '旧场景', prompt: '保留已有提示词' };
            const prior = { model: 'gemini', geminiKey: 'fixture-asr-key', textPostProcessEnabled: false,
                promptProfiles: [oldScene], activePromptProfileId: oldScene.id,
                sceneHotkeys: { enabled: true, mapping: { 1: oldScene.id }, shortcuts: { 1: 'Alt+Numpad1' } } };
            storage.set('settings', prior);
            loadSettings();
            loadSettings();
            const migrated = storage.get('settings');
            const preserved = JSON.stringify(migrated.promptProfiles[0]) === JSON.stringify(oldScene)
                && migrated.activePromptProfileId === oldScene.id && migrated.sceneHotkeys.mapping[1] === oldScene.id
                && migrated.sceneHotkeys.shortcuts[1] === 'Alt+Numpad1'
                && migrated.promptProfiles.filter(p => p.id === id).length === 1;
            const available = Array.from(promptProfileSelect.options).some(o => o.value === id)
                && sceneHotkeyProfileSelects.every(s => Array.from(s.options).some(o => o.value === id));
            persistSceneHotkeys({ mapping: { 2: id }, shortcuts: { 2: 'Alt+Numpad2' } });
            handleGlobalHotkey('Alt+Numpad2');
            const selected = promptProfileSelect.value === id && storage.get('settings').activePromptProfileId === id;
            const transcript = '呃先查日志，查日志，然后跑已有测试，别部署';
            const expected = '目标：定位问题并验证。\\n1. 检查日志。\\n2. 运行已有测试。\\n约束：禁止部署。';
            const audio = new Blob(['audio'], { type: 'audio/webm' });
            let recognitionPrompt = '';
            let asrCalls = 0;
            callGemini = async (_blob, _key, _model, prompt) => {
                recognitionPrompt = prompt;
                asrCalls++;
                return transcript;
            };
            await processAudio(audio, { autoInsert: true });
            const disabledBlocked = asrCalls === 0 && workspace.status.textContent.includes('启用文本后处理');
            storage.set('settings', { ...storage.get('settings'), textPostProcessEnabled: true, textModelSource: 'shared',
                sharedTextSelection: { providerId: 'opencode:openai', modelId: 'gpt-6-sol' } });
            let request;
            window.electronAPI.sharedAi.processText = async args => { request = args; return expected; };
            const insertsBefore = __speechTest.inserts.length;
            await processAudio(audio, { autoInsert: true });
            const routed = recognitionPrompt.includes('只输出转写文本') && request.text === transcript
                && request.prompt.includes('口吃') && request.prompt.includes('待确认')
                && request.prompt.includes('交付与验收') && request.prompt.includes('不回答或执行');
            const delivered = workspace.result.value === expected && __speechTest.inserts.at(-1) === expected
                && __speechTest.inserts.length === insertsBefore + 1;
            let localRequest;
            storage.set('settings', { ...storage.get('settings'), textModelSource: 'local', activeTextProviderId: 'fixture-text',
                textProviderProfiles: [{ id: 'fixture-text', name: '本地测试', baseUrl: 'https://example.test/v1', apiKey: 'fixture', model: 'test-model' }] });
            window.electronAPI.openaiCompatible.textGenerate = async args => { localRequest = args; return ''; };
            await processAudio(audio, { autoInsert: true });
            const failureSafe = localRequest.requireOutput === true && localRequest.userText === transcript
                && workspace.result.value === transcript && workspace.status.textContent.includes('已保留原始转写')
                && __speechTest.inserts.length === insertsBefore + 1;
            promptDeleteBtn.click();
            loadSettings();
            const deletionRespected = !storage.get('settings').promptProfiles.some(p => p.id === id);
            return { preserved, available, selected, disabledBlocked, routed, delivered, failureSafe, deletionRespected };
        })()`);
        for (const [name, passed] of Object.entries(taskScene)) assert.equal(passed, true, name);
        const navigation = await window.webContents.executeJavaScript(`(() => {
            const page = id => document.querySelector('[data-page="' + id + '"]').click();
            const visible = () => Array.from(document.querySelectorAll('[data-settings-page]')).filter(p => !p.hidden).map(p => p.id);
            page('section-text');
            const draft = document.getElementById('system-prompt');
            draft.value = '尚未保存的场景草稿';
            page('section-lan');
            const lan = visible();
            const saveHidden = document.getElementById('settings-footer').hidden;
            page('section-text');
            return { lan, saveHidden, text: visible(), saveVisible: !document.getElementById('settings-footer').hidden, draft: draft.value };
        })()`);
        assert.deepStrictEqual(navigation, { lan: ['section-lan'], saveHidden: true, text: ['section-text'], saveVisible: true, draft: '尚未保存的场景草稿' });
        for (const width of [800, 620]) {
            window.setSize(width, 720);
            await new Promise(resolve => setTimeout(resolve, 50));
            const dimensions = await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('[data-page]'), button => {
                button.click();
                const area = document.getElementById('settings');
                return { page: button.dataset.page, overflow: Math.max(area.scrollWidth - area.clientWidth,
                    document.documentElement.scrollWidth - document.documentElement.clientWidth) };
            })`);
            for (const { page, overflow } of dimensions) assert.ok(overflow <= 1, `${width}px ${page} 横向溢出 ${overflow}px`);
        }
        assert.deepStrictEqual(errors, []);
        console.log('AI 语音输入法 Electron 工作台交互测试通过');
    } finally {
        if (window && !window.isDestroyed()) window.destroy();
        app.quit();
    }
}).catch(error => { console.error(error); app.exit(1); });
