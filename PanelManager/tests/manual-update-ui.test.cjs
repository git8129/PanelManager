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
function setup() {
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
        updateSerialStatusBar() {}, setCurrentFirmwareDisconnected() {}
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
