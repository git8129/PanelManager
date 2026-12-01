const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../wwwroot/script.js'), 'utf8');
function section(start, end) {
    const offset = source.indexOf(start);
    const limit = source.indexOf(end, offset);
    assert.ok(offset >= 0 && limit > offset);
    return source.slice(offset, limit);
}
function setup(extra = {}) {
    const nodes = Object.fromEntries(['manualUpdateProgress', 'manualUpdateWarning', 'manualUpdateProgressFill',
        'manualUpdateProgressText', 'manualUpdateProgressDetails', 'hostAppVersion']
        .map(id => [id, { textContent: '', title: '', style: {}, dataset: {} }]));
    const errors = [];
    const context = vm.createContext({
        document: { getElementById: id => nodes[id] },
        console: { error: (...args) => errors.push(args.at(-1)), log() {} },
        manualUpdateLastPercent: 35,
        bootNoticeShown: false,
        finishManualUpdateProgress() {}, setManualUpdateButtonBusy() {}, showToast() {},
        updateSerialStatusBar() {}, setCurrentFirmwareDisconnected() {},
        ...extra
    });
    vm.runInContext(section('function handleEvent(message)', 'function getSecurityName('), context);
    vm.runInContext(section('function renderManualUpdateProgress(', 'function handleManualUpdateConfirmation('), context);
    return { context, nodes, errors };
}

test('按底层原因而非 PMFW 包装前缀分类，保留诊断码并限制提示长度', () => {
    const { context } = setup();
    const cases = [
        ['执行 PMFW 下载失败（ISD 错误 3）：无法打开设备（Win32 错误 5）', '访问被拒绝，请检查文件或设备权限（Win32 5）'],
        ['打开并验证 PMFW失败（ISD 错误 2）：读取 PMFW 失败：系统找不到指定的文件。 (os error 2)', '固件文件读取失败，请检查路径（Win32 2）'],
        ['执行 PMFW 下载失败（ISD 错误 5）：写入恢复日志失败 (os error 112)', '磁盘空间不足，请清理后重试（Win32 112）'],
        ['执行 PMFW 下载失败（ISD 错误 5）：恢复日志包哈希与当前下载包不匹配', '烧录恢复记录读写或匹配失败（ISD 5）'],
        ['执行 PMFW 下载失败（ISD 错误 4）：Flash 校验失败：CRC 不匹配', '闪存擦写或校验失败（ISD 4）'],
        ['执行 PMFW 下载失败（ISD 错误 3）：ISD SCSI 传输失败（Win32 错误 1117）', '下载态设备访问或通信失败（Win32 1117）'],
        ['执行 PMFW 下载失败（ISD 错误 4）：Loader 启动失败', '加载程序启动或传输失败（ISD 4）'],
        ['打开并验证 PMFW失败（ISD 错误 2）：PMFW v2 校验失败：signature 不匹配', '固件签名校验失败，请使用官方包（ISD 2）'],
        ['打开并验证 PMFW失败（ISD 错误 2）：PMFW v2 校验失败：entry SHA-256 不匹配', '固件或加载程序完整性校验失败（ISD 2）'],
        ['打开并验证 PMFW失败（ISD 错误 2）：PMFW v2 校验失败：flashLength 无效', 'PMFW 格式或内容校验失败（ISD 2）'],
        ['执行 PMFW 下载失败（ISD 错误 3）：设备身份不匹配：Flash 规格错误', '设备型号或闪存规格不匹配（ISD 3）'],
        ['等待唯一下载设备超时：15s', '设备响应超时，请检查 USB 连接'],
        ['正常模式设备未在 600s 内稳定启动', '写入后启动未确认，请检查设备'],
        ['文件被另一个进程使用 (os error 32)', '文件或设备被占用，请关闭占用程序（Win32 32）'],
        ['IsdDownload.dll ABI 版本不兼容', '下载组件异常，请重装当前版本'],
        ['<img src=x onerror=alert(1)>', '固件烧录失败，请查看详细错误'],
        ['', '固件烧录失败，请查看详细错误']
    ];
    for (const [error, expected] of cases) {
        assert.equal(context.localizeManualUpdateError(error), expected);
        assert.ok(expected.length <= 40);
    }
});

test('兼容确认显示实际差异，倒计时后仅批准当前请求，后续差异需重新确认', () => {
    const requests = [];
    let currentTime = 0;
    let countdown;
    let modal;
    const confirm = { classList: new Set(), style: {} };
    confirm.classList.remove = confirm.classList.delete.bind(confirm.classList);
    const cancel = { style: {} };
    const close = {};
    const { context, nodes } = setup({
        performance: { now: () => currentTime },
        setInterval: callback => { countdown = callback; return 1; },
        clearInterval: () => { countdown = undefined; },
        showModal: (title, detail, action) => {
            modal = { title, detail, action };
            confirm.disabled = false;
        },
        closeMainModal: () => { modal = undefined; },
        sendMessage: (module, command, data, callback) => requests.push({ command, data, callback })
    });
    Object.assign(nodes, { modalConfirm: confirm, modalCancel: cancel, modalClose: close,
        modalBody: { contains: detail => detail === modal?.detail } });
    context.document.createElement = () => ({
        children: [], appendChild(child) { this.children.push(child); }
    });
    const prompt = { status: 'confirm_device_compatibility', requestId: 'chip',
        message: 'Chip ID 为 0x00006F01，要求 0x00006F00', delaySeconds: 0 };
    context.handleManualUpdateEvent('event', prompt);
    assert.equal(confirm.textContent, '忽略并继续');
    assert.equal(modal.detail.children[0].textContent, prompt.message);
    close.onclick();
    assert.equal(requests[0].data.continue, false);
    requests[0].callback({ code: 0 });
    assert.equal(modal, undefined);

    context.handleManualUpdateEvent('event', { ...prompt, requestId: 'flash',
        message: 'Flash 存储类型为 0，要求 3\nFlash max-page 为 0x00004000，要求 0x00008000', delaySeconds: 5 });
    assert.equal(confirm.classList.has('btn-danger'), true);
    assert.equal(confirm.disabled, true);
    assert.match(modal.detail.children[0].textContent, /存储类型为 0/);
    assert.match(modal.detail.children.at(-1).textContent, /仅本次尝试.*丢失用户数据/);
    assert.equal(modal.action(), false);
    assert.equal(requests.length, 1);
    currentTime = 5000;
    countdown();
    assert.equal(confirm.disabled, false);
    modal.action();
    modal.action();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].data.requestId, 'flash');
    assert.equal(requests[1].data.continue, true);
    context.handleManualUpdateEvent('event', { ...prompt, requestId: 'changed',
        message: '设备或 Flash 信息发生变化，之前的确认已失效', delaySeconds: 5 });
    requests[1].callback({ code: 0 });
    assert.match(modal.detail.children[0].textContent, /之前的确认已失效/);
    assert.equal(confirm.disabled, true);
    cancel.onclick();
    assert.equal(requests[2].data.requestId, 'changed');
    assert.equal(requests[2].data.continue, false);
    requests[2].callback({ code: 0 });
    assert.equal(confirm.classList.has('btn-danger'), false);

    context.handleManualUpdateEvent('event', { status: 'error',
        error: '执行 PMFW 下载失败（ISD 错误 3）：设备身份不匹配：下载设备已变化或不再唯一，之前的确认失效，请重新开始' });
    assert.match(modal.detail.children[0].textContent, /不再唯一/);
    assert.equal(modal.action, undefined);
    assert.equal(requests.length, 3);
});

test('错误详情仅放在悬停文本和控制台，重试清除旧详情且保留进度', () => {
    const { context, nodes, errors } = setup();
    const raw = '执行 PMFW 下载失败（ISD 错误 4）：Flash 校验失败：' + '<img src=x>'.repeat(100);
    context.handleManualUpdateEvent('event', { status: 'error', error: raw });
    assert.equal(nodes.manualUpdateProgressDetails.textContent, '闪存擦写或校验失败（ISD 4）');
    assert.equal(nodes.manualUpdateProgressDetails.title, raw);
    assert.equal(nodes.manualUpdateProgressDetails.innerHTML, undefined);
    assert.equal(nodes.manualUpdateProgressText.textContent, '35%');
    assert.equal(nodes.manualUpdateProgress.dataset.state, 'error');
    assert.equal(errors.at(-1), raw);
    context.renderManualUpdateProgress(0, '重新开始');
    assert.equal(nodes.manualUpdateProgressDetails.title, '');
});

test('关于页使用宿主实际版本，不依赖设备连接或在线检查更新', () => {
    const { context, nodes } = setup();
    context.handleEvent({ mod: 0, cmd: 'status', data: { version: '1.1.5' } });
    assert.equal(nodes.hostAppVersion.textContent, '版本 v1.1.5');
    context.handleEvent({ mod: 0, cmd: 'status', data: {} });
    assert.equal(nodes.hostAppVersion.textContent, '版本 v1.1.5');
});

test('浏览只打开一次，不因等待超时；取消保留原路径，失败后可重试', () => {
    const button = { disabled: false };
    const input = { value: 'C:\\original.pmfw' };
    const requests = [];
    const toasts = [];
    const timers = [];
    const context = vm.createContext({
        document: { getElementById: id => id === 'browseFirmwareBtn' ? button : input },
        console: { log() {}, error() {} },
        showToast: text => toasts.push(text),
        setTimeout: callback => timers.push(callback),
        window: { __panelManagerHostCapability: 'test' },
        WebSocket: { OPEN: 1 },
        wsConnected: true,
        ws: { readyState: 1, send: message => requests.push(JSON.parse(message)) },
        generateMessageId: () => String(requests.length),
        messageCallbacks: new Map()
    });
    vm.runInContext(section('function sendMessageWithTimeout(', 'function formatDeviceCommandError('), context);
    vm.runInContext(section('function browseFirmwareFile(', 'function startManualUpdate('), context);

    context.browseFirmwareFile();
    context.browseFirmwareFile();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].cmd, 'pickFirmwareFile');
    assert.equal(button.disabled, true);
    assert.equal(timers.length, 0);
    context.handleWebSocketMessage({ type: 1, id: '0', code: 0, data: { cancelled: true } });
    assert.equal(input.value, 'C:\\original.pmfw');
    assert.equal(button.disabled, false);
    assert.deepEqual(toasts, []);

    context.browseFirmwareFile();
    context.handleWebSocketMessage({ type: 1, id: '1', code: 1 });
    assert.equal(button.disabled, false);
    assert.equal(toasts.pop(), '固件文件选择失败');
    context.browseFirmwareFile();
    context.handleWebSocketMessage({ type: 1, id: '2', code: 0, data: {
        path: 'C:\\测试.pmfw', name: '测试.pmfw'
    } });
    assert.equal(input.value, 'C:\\测试.pmfw');
    assert.equal(button.disabled, false);
    assert.deepEqual(toasts, ['已选择: 测试.pmfw']);
});
