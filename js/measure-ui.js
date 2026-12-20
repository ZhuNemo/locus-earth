import { showToast } from './utils.js';
import { collapsePanelThen } from './ui.js';
import { registerTool, claim, release } from './tool-modes.js';
import { askConfirm, askText } from './dialogs.js';

export function initMeasureUI(viewer, measureTools) {
    const measureToolbar = document.getElementById('measureToolbar');
    const measureFloatingBtn = document.getElementById('measureFloatingBtn');
    const measureBtn = document.getElementById('measureBtn');
    const measureDoneBtn = document.getElementById('measureDoneBtn');

    /** 测量按钮高亮开关（与标记/街景一致） */
    function setMeasureBtnActive(active) {
        if (measureBtn) measureBtn.classList.toggle('active', active);
    }

    /** 完全退出测量：关工具条、清数据、还原按钮与光标 */
    function exitMeasureMode() {
        measureTools.clear();
        if (measureDoneBtn) measureDoneBtn.style.display = 'none';
        measureToolbar.classList.remove('is-opening');
        measureToolbar.classList.add('is-closing');
        setTimeout(() => {
            measureToolbar.style.display = 'none';
            measureToolbar.classList.remove('is-closing');
        }, 220);
        measureFloatingBtn.style.display = 'none';
        viewer.canvas.style.cursor = 'default';
        setMeasureBtnActive(false);
    }

    function getFloatingButtonPosition() {
        const left = Number.parseFloat(measureFloatingBtn.style.left) || measureFloatingBtn.offsetLeft || 16;
        const top = Number.parseFloat(measureFloatingBtn.style.top) || measureFloatingBtn.offsetTop || 80;
        return { left, top };
    }

    // 1. 打开测量菜单
    // 先收主面板、等动画结束再展开工具条，否则两者会互相压叠。
    // 互斥：测量占用地图左键，必须先挤掉标记与街景。
    measureBtn.addEventListener('click', () => {
        claim('measure');
        setMeasureBtnActive(true);
        // 先记录锚点位置再隐藏按钮：display:none 之后 offsetLeft/offsetTop
        // 会变成 0，位置就只剩 style.left/top 这一个来源，首次点击容易落到兜底值。
        const anchor = getFloatingButtonPosition();
        measureFloatingBtn.style.display = 'none';
        collapsePanelThen(() => {
            showToolbarAtButtonPosition(anchor);
            showToast('📏 选择测量方式');
        }, { waitForTransition: true });
    });

    // 注册到互斥中心：被标记/街景挤掉时，由它来调我们的退出回调
    registerTool('measure', exitMeasureMode);

    // 2. 测面积、测距离、清除按钮
    document.getElementById('toolbarAreaBtn').addEventListener('click', () => {
        measureTools.startArea();
        showToast('📐 请在地图上轻触添加点');
    });
    document.getElementById('toolbarDistBtn').addEventListener('click', () => {
        measureTools.startDistance();
        showToast('📏 请在地图上轻触添加点');
    });
    document.getElementById('toolbarClearBtn').addEventListener('click', () => {
        measureTools.clear();
        showToast('🧹 已清除测量数据');
    });

    // 3. 右上角「完成」按钮
    //    只在当前测量达到可保存条件时出现（测距 ≥2 点 / 测面积 ≥3 点）。
    //    显隐由 measure.js 的草稿状态驱动，这里不自己推断点数。
    if (measureDoneBtn) {
        measureTools.onDraftChange(({ ready }) => {
            measureDoneBtn.style.display = ready ? 'flex' : 'none';
        });

        measureDoneBtn.addEventListener('click', async () => {
            // 先问「是否保存」，再问名字：两步都在页内弹窗里完成，
            // 不用原生 confirm / prompt（Android 外壳里会变成系统对话框）
            const ok = await askConfirm('是否将当前测量保存到收藏夹？', {
                title: '保存测量',
                icon: '#i-folder',
                okText: '保存',
            });
            if (!ok) return;

            const name = await askText({
                title: '保存到收藏夹',
                label: '名称',
                icon: '#i-folder',
                defaultValue: measureTools.suggestName(),
                placeholder: '例如：园区周长、地块 A',
                maxLength: 40,
            });
            if (!name) return;

            const result = measureTools.saveDraft(name);
            if (result) {
                if (result.persisted) {
                    showToast(`✅ 已保存到收藏夹：${result.shape.name}`, 3000, 'success');
                } else {
                    showToast('已保存到地图，但写入本地存储失败：本地存储不可用或空间不足', 4200, 'error');
                }
            }
        });
    }

    // 4. 展开/收起动画
    //    anchor：可选，显式指定工具条的锚点位置（不传则按悬浮按钮当前位置算）
    function showToolbarAtButtonPosition(anchor) {
        const { left: buttonLeft, top: buttonTop } = anchor || getFloatingButtonPosition();
        const left = Math.max(12, Math.min(buttonLeft, window.innerWidth - measureToolbar.offsetWidth - 12));
        const top = Math.max(80, Math.min(buttonTop, window.innerHeight - measureToolbar.offsetHeight - 12));
        measureToolbar.style.left = `${left}px`;
        measureToolbar.style.top = `${top}px`;
        measureToolbar.style.right = 'auto';
        measureToolbar.style.display = 'flex';
        measureToolbar.classList.remove('is-closing');
        measureToolbar.classList.remove('is-opening');
        void measureToolbar.offsetWidth;
        measureToolbar.classList.add('is-opening');
        setTimeout(() => measureToolbar.classList.remove('is-opening'), 240);
    }

    function collapseToolbar() {
        measureToolbar.classList.remove('is-opening');
        measureToolbar.classList.add('is-closing');
        const toolbarLeft = measureToolbar.offsetLeft || 16;
        const toolbarTop = measureToolbar.offsetTop || 80;
        measureFloatingBtn.style.left = `${toolbarLeft}px`;
        measureFloatingBtn.style.top = `${toolbarTop}px`;
        measureFloatingBtn.style.right = 'auto';
        measureFloatingBtn.style.transform = 'none';
        measureFloatingBtn.style.display = 'flex';
        setTimeout(() => {
            measureToolbar.style.display = 'none';
            measureToolbar.classList.remove('is-closing');
        }, 220);
    }

    document.getElementById('toolbarBackBtn').addEventListener('click', collapseToolbar);

    document.getElementById('toolbarExitBtn').addEventListener('click', () => {
        exitMeasureMode();
        release('measure');
        showToast('✅ 已退出测量模式');
    });

    // 5. 拖拽功能
    let isDragging = false;
    let hasDragged = false;
    let suppressClick = false; 
    let startX, startY, initialLeft, initialTop;

    function getClientPos(e) {
        if (e.clientX !== undefined) return { x: e.clientX, y: e.clientY };
        if (e.touches && e.touches.length > 0) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
        return { x: 0, y: 0 };
    }

    function startDrag(e) {
        isDragging = true;
        hasDragged = false;
        const pos = getClientPos(e);
        startX = pos.x;
        startY = pos.y;
        initialLeft = measureFloatingBtn.offsetLeft;
        initialTop = measureFloatingBtn.offsetTop;
        measureFloatingBtn.style.transform = 'none';
        measureFloatingBtn.style.left = initialLeft + 'px';
        measureFloatingBtn.style.top = initialTop + 'px';
        measureFloatingBtn.style.right = 'auto'; 
    }

    function drag(e) {
        if (!isDragging) return;
        e.preventDefault(); 
        const pos = getClientPos(e);
        const dx = pos.x - startX;
        const dy = pos.y - startY;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
            hasDragged = true;
            suppressClick = true; 
        }
        const btnWidth = measureFloatingBtn.offsetWidth;
        const btnHeight = measureFloatingBtn.offsetHeight;
        const maxLeft = window.innerWidth - btnWidth - 10; 
        const maxTop = window.innerHeight - btnHeight - 10;
        let newLeft = initialLeft + dx;
        let newTop = initialTop + dy;
        newLeft = Math.max(10, Math.min(newLeft, maxLeft));
        newTop = Math.max(10, Math.min(newTop, maxTop));
        measureFloatingBtn.style.left = newLeft + 'px';
        measureFloatingBtn.style.top = newTop + 'px';
    }

    function endDrag() {
        isDragging = false;
        startX = null;
        startY = null;
        if (hasDragged) {
            setTimeout(() => { suppressClick = false; hasDragged = false; }, 100);
        }
    }

    measureFloatingBtn.addEventListener('mousedown', startDrag);
    measureFloatingBtn.addEventListener('touchstart', startDrag, {passive: false});
    document.addEventListener('mousemove', drag);
    document.addEventListener('touchmove', drag, {passive: false});
    document.addEventListener('mouseup', endDrag);
    document.addEventListener('touchend', endDrag);

    measureFloatingBtn.addEventListener('click', () => {
        if (suppressClick) return;
        measureFloatingBtn.style.display = 'none';
        showToolbarAtButtonPosition();
    });
    measureFloatingBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
            e.preventDefault();
            measureFloatingBtn.click();
        }
    });
}