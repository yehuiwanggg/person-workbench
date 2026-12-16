/* 视频工作台原型交互：提示条、节点属性、分镜筛选与详情。只做原型演示，不含真实生成逻辑。 */
(() => {
  const toast = document.createElement('div');
  toast.className = 'pw-toast';
  toast.innerHTML = '<span class="ok">●</span><span class="t"></span>';
  document.body.appendChild(toast);
  let timer = 0;
  const showToast = (text) => {
    toast.querySelector('.t').textContent = text;
    toast.classList.add('is-on');
    clearTimeout(timer);
    timer = setTimeout(() => toast.classList.remove('is-on'), 2200);
  };

  document.addEventListener('click', (event) => {
    const toastEl = event.target.closest('[data-toast]');
    if (toastEl) showToast(toastEl.getAttribute('data-toast'));

    const sw = event.target.closest('.switch');
    if (sw) {
      sw.classList.toggle('is-on');
      sw.setAttribute('aria-checked', sw.classList.contains('is-on') ? 'true' : 'false');
    }

    // 分段控件：同组单选。分镜状态筛选有自己的筛选逻辑，交给下面处理。
    const segBtn = event.target.closest('.seg button');
    if (segBtn && !segBtn.hasAttribute('data-filter')) {
      const group = segBtn.closest('.seg');
      if (group) {
        group.querySelectorAll('button').forEach((button) => button.classList.remove('is-on'));
        segBtn.classList.add('is-on');
      }
    }
  });

  /* ── 工作流：节点选中 + 右侧属性面板 ─────────────────────── */
  const WORKFLOW_NODES = {
    '主题与脚本': {
      tag: '输入',
      icon: 'alt',
      fields: `
        <div class="frow"><span class="flabel">主题</span><div class="fctrl"><input class="finput" value="山野咖啡 45 秒品牌短片" aria-label="主题"></div></div>
        <div class="frow"><span class="flabel">核心卖点</span><div class="fctrl"><div class="fbox">0 糖 0 脂 · 冷萃锁鲜 · 3 秒即溶<br>场景：清晨窗边 / 山间徒步 / 篝火露营</div></div></div>
        <div class="frow"><span class="flabel">风格</span><div class="fctrl"><select class="select"><option>自然 · 温暖 · 治愈</option><option>高对比 · 快节奏</option><option>极简 · 产品大片</option></select></div></div>
        <div class="frow"><span class="flabel">时长</span><div class="fctrl"><div class="seg"><button class="is-on">45s</button><button>30s</button><button>60s</button></div></div></div>
        <div class="frow"><span class="flabel">画幅</span><div class="fctrl"><div class="seg"><button class="is-on">16:9</button><button>9:16</button><button>1:1</button></div></div></div>
        <div class="frow"><span class="flabel">参考素材</span><div class="fctrl"><div class="fbox">产品图 3 张 · 卖点文档 1 份 · 品牌 Logo</div></div></div>`,
      cost: '0.00',
      costSub: '输入节点不产生生成费用',
      costHint: '12 镜 · 45s · 16:9',
    },
    '剧本拆解': {
      tag: 'LLM · 本地',
      icon: 'plain',
      fields: `
        <div class="frow"><span class="flabel">模型</span><div class="fctrl"><select class="select" data-model-select><optgroup label="本地模型（Ollama）"><option data-cost="0.00" data-badge="本地 Ollama" data-source="local" data-note="使用本地 DeepSeek-R1-14B，无额外费用" selected>本地 · DeepSeek-R1-14B</option><option data-cost="0.00" data-badge="本地 Qwen3" data-source="local" data-note="使用本地 Qwen3-14B，无额外费用">本地 · Qwen3-14B</option></optgroup><optgroup label="云模型"><option data-cost="0.18" data-badge="云 · DeepSeek" data-source="cloud" data-note="按 token 计费 · 约 ¥0.18">云 · DeepSeek V3.2</option><option data-cost="0.54" data-badge="云 · Claude" data-source="cloud" data-note="按 token 计费 · 约 ¥0.54">云 · Claude Sonnet 4.5</option></optgroup></select></div></div>
        <div class="frow"><span class="flabel">结构</span><div class="fctrl"><select class="select"><option>3 段式：日常 → 产品 → 场景</option><option>问题 → 解决 → 行动</option><option>自由叙事</option></select></div></div>
        <div class="frow"><span class="flabel">语气</span><div class="fctrl"><select class="select"><option>克制、有画面感</option><option>轻快、口语化</option><option>专业、理性</option></select></div></div>
        <div class="frow"><span class="flabel">约束</span><div class="fctrl"><div class="fbox">每镜 ≤ 4s；旁白每镜不超过 2 句；不出现竞品名称。</div></div></div>
        <div class="frow"><span class="flabel">输出</span><div class="fctrl"><div class="fbox">12 镜分镜表（镜号 / 画面 / 旁白 / 时长）</div></div></div>`,
      cost: '0.00',
      costSub: '使用本地模型，无额外费用',
      costHint: '约 18 秒 · 1,860 tokens',
    },
    '分镜设计': {
      tag: 'LLM · 本地',
      icon: 'plain',
      fields: `
        <div class="frow"><span class="flabel">模型</span><div class="fctrl"><select class="select" data-model-select><optgroup label="本地模型（Ollama）"><option data-cost="0.00" data-badge="本地 Ollama" data-source="local" data-note="使用本地 DeepSeek-R1-14B，无额外费用" selected>本地 · DeepSeek-R1-14B</option><option data-cost="0.00" data-badge="本地 Qwen3" data-source="local" data-note="使用本地 Qwen3-14B，无额外费用">本地 · Qwen3-14B</option></optgroup><optgroup label="云模型"><option data-cost="0.18" data-badge="云 · DeepSeek" data-source="cloud" data-note="按 token 计费 · 约 ¥0.18">云 · DeepSeek V3.2</option><option data-cost="0.54" data-badge="云 · Claude" data-source="cloud" data-note="按 token 计费 · 约 ¥0.54">云 · Claude Sonnet 4.5</option></optgroup></select></div></div>
        <div class="frow"><span class="flabel">分镜密度</span><div class="fctrl"><div class="seg"><button>8 镜</button><button class="is-on">12 镜</button><button>16 镜</button></div></div></div>
        <div class="frow"><span class="flabel">景别偏好</span><div class="fctrl"><select class="select"><option>中景 / 特写交替</option><option>全景为主</option><option>特写为主</option></select></div></div>
        <div class="frow"><span class="flabel">输出字段</span><div class="fctrl"><div class="fbox">画面描述 · 景别 · 运镜 · 时长 · 旁白 · 首帧提示词</div></div></div>
        <div class="frow"><span class="flabel">风格锚点</span><div class="fctrl"><div class="fbox">自然光、暖色调、胶片颗粒、浅景深；人物与产品保持同一色调。</div></div></div>`,
      cost: '0.00',
      costSub: '使用本地模型，无额外费用',
      costHint: '输出 12 镜 · 平均 3.5s',
    },
    '画面生成': {
      tag: '图生视频 · 混合',
      icon: '',
      fields: `
        <div class="frow"><span class="flabel">生成方式</span><div class="fctrl"><select class="select"><option>首帧图 + 提示词</option><option>文生视频</option><option>首尾帧</option></select></div></div>
        <div class="frow"><span class="flabel">模型</span><div class="fctrl"><select class="select" data-model-select><option data-cost="30.80" data-badge="本地1·云11" data-source="mixed" data-note="11 镜云 × ¥2.80 + 1 镜本地 ¥0.00 · 占预算 76%" data-time="预计 4 分 30 秒" selected>按镜头路由（本地优先）</option><option data-cost="0.00" data-badge="本地 Wan2.2" data-source="local" data-note="12 镜本地 Wan 2.2 · 不产生 API 费用" data-time="预计 18 分 40 秒">本地 · Wan 2.2 图生视频</option><option data-cost="33.60" data-badge="云 · 可灵" data-source="cloud" data-note="12 镜 × ¥2.80 · 占工作流预算 78%" data-time="预计 4 分 30 秒">云 · 可灵 1.6</option><option data-cost="22.80" data-badge="云 · 即梦" data-source="cloud" data-note="12 镜 × ¥1.90 · 占预算 56%" data-time="预计 5 分 10 秒">云 · 即梦 Seedance 1.0</option></select></div></div>
        <div class="frow"><span class="flabel">模型来源</span><div class="fctrl"><div class="source-tags" id="node-source-tags"><span class="source-tag local">本地 1 镜</span><span class="source-tag cloud">云 11 镜</span><span class="faint">本地素材不出机</span></div></div></div>
        <div class="frow"><span class="flabel">分辨率</span><div class="fctrl"><div class="seg"><button>720p</button><button class="is-on">1080p</button></div></div></div>
        <div class="frow"><span class="flabel">时长</span><div class="fctrl"><div class="seg"><button class="is-on">5s</button><button>10s</button></div></div></div>
        <div class="frow"><span class="flabel">运镜</span><div class="fctrl"><select class="select"><option>跟随分镜（缓慢推近）</option><option>固定机位</option><option>缓慢拉远</option><option>横移</option></select></div></div>
        <div class="frow"><span class="flabel">随机种子</span><div class="fctrl"><input class="finput mono" value="48213" aria-label="随机种子"></div></div>
        <div class="frow"><span class="flabel">失败重试</span><div class="fctrl"><select class="select"><option>自动重试 2 次</option><option>自动重试 1 次</option><option>不重试</option></select></div></div>
        <div class="frow"><span class="flabel">提示词</span><div class="fctrl"><div class="fbox">沿用分镜描述；追加风格词：自然光、暖色调、胶片颗粒、浅景深。</div></div></div>
        <div class="frow"><span class="flabel">首帧图</span><div class="fctrl"><div class="fbox">分镜 #03 关键帧（自动生成）</div></div></div>`,
      cost: '30.80',
      costSub: '11 镜云 × ¥2.80 + 1 镜本地 ¥0.00 · 占预算 76%',
      costHint: '预计 4 分 30 秒',
    },
    '配音生成': {
      tag: 'TTS · 云',
      icon: 'alt',
      fields: `
        <div class="frow"><span class="flabel">模型</span><div class="fctrl"><select class="select" data-model-select><optgroup label="云模型"><option data-cost="3.60" data-badge="云 · 豆包" data-source="cloud" data-note="12 段 × ¥0.30 · 占预算 9%" data-time="预计 24 秒" selected>云 · 豆包语音 2.0</option><option data-cost="4.20" data-badge="云 · MiniMax" data-source="cloud" data-note="12 段 × ¥0.35 · 占预算 10%" data-time="预计 30 秒">云 · MiniMax Speech</option></optgroup><optgroup label="本地模型"><option data-cost="0.00" data-badge="本地 CosyVoice" data-source="local" data-note="本地 CosyVoice 3 · 不产生 API 费用，占用本机算力" data-time="预计 1 分 10 秒">本地 · CosyVoice 3</option></optgroup></select></div></div>
        <div class="frow"><span class="flabel">音色</span><div class="fctrl"><select class="select"><option>林晓 · 温暖女声</option><option>阿哲 · 低沉男声</option><option>小满 · 活泼少女</option></select></div></div>
        <div class="frow"><span class="flabel">语速</span><div class="fctrl"><input class="finput mono" value="1.05" aria-label="语速"></div></div>
        <div class="frow"><span class="flabel">输出</span><div class="fctrl"><div class="fbox">WAV · 48kHz · 12 段，按分镜时长对齐</div></div></div>
        <div class="frow"><span class="flabel">停顿</span><div class="fctrl"><select class="select"><option>按标点自动停顿</option><option>固定 0.4s 句间停顿</option></select></div></div>`,
      cost: '3.60',
      costSub: '12 段 × ¥0.30 · 占预算 9%',
      costHint: '预计 24 秒',
    },
    '音乐生成': {
      tag: '音乐 · 云',
      icon: 'alt',
      fields: `
        <div class="frow"><span class="flabel">来源</span><div class="fctrl"><select class="select" data-model-select><optgroup label="本地"><option data-cost="0.00" data-badge="本地曲库" data-source="local" data-note="本地曲库匹配 · 无额外费用" data-time="预计 20 秒">本地 · 曲库匹配</option></optgroup><optgroup label="云模型"><option data-cost="6.00" data-badge="云 · 曲库AI" data-source="cloud" data-note="1 首 × ¥6.00 · 占预算 15%" data-time="预计 40 秒" selected>云 · 曲库匹配 + AI 续写</option><option data-cost="8.00" data-badge="云 · AI配乐" data-source="cloud" data-note="1 首 × ¥8.00 · 占预算 18%" data-time="预计 55 秒">云 · AI 生成原创配乐</option></optgroup></select></div></div>
        <div class="frow"><span class="flabel">风格</span><div class="fctrl"><select class="select"><option>轻快民谣</option><option>温暖钢琴</option><option>山野氛围</option></select></div></div>
        <div class="frow"><span class="flabel">BPM</span><div class="fctrl"><input class="finput mono" value="92" aria-label="BPM"></div></div>
        <div class="frow"><span class="flabel">时长</span><div class="fctrl"><div class="seg"><button class="is-on">45s</button><button>30s</button><button>60s</button></div></div></div>
        <div class="frow"><span class="flabel">混音</span><div class="fctrl"><select class="select"><option>旁白时自动压低 8dB</option><option>不自动压低</option></select></div></div>`,
      cost: '6.00',
      costSub: '1 首 × ¥6.00 · 占预算 15%',
      costHint: '预计 40 秒',
    },
    '字幕生成': {
      tag: '字幕',
      icon: 'plain',
      fields: `
        <div class="frow"><span class="flabel">来源</span><div class="fctrl"><select class="select"><option>旁白文本对齐</option><option>语音识别（ASR）</option></select></div></div>
        <div class="frow"><span class="flabel">每行字数</span><div class="fctrl"><input class="finput mono" value="14" aria-label="每行字数"></div></div>
        <div class="frow"><span class="flabel">样式</span><div class="fctrl"><select class="select"><option>底部居中 · 白字半透明底</option><option>底部居中 · 无底色</option><option>描边白字</option></select></div></div>
        <div class="frow"><span class="flabel">烧录</span><div class="fctrl"><label class="switch is-on"><i></i>烧录进画面（外挂 SRT 同步导出）</label></div></div>`,
      cost: '0.00',
      costSub: '本地对齐，无额外费用',
      costHint: '预计 18 条字幕',
    },
    '合成剪辑': {
      tag: '本地合成',
      icon: 'plain',
      fields: `
        <div class="frow"><span class="flabel">引擎</span><div class="fctrl"><select class="select"><option>FFmpeg 7.1（本地）</option></select></div></div>
        <div class="frow"><span class="flabel">转场</span><div class="fctrl"><select class="select"><option>淡入淡出 0.4s</option><option>硬切</option><option>按节拍切</option></select></div></div>
        <div class="frow"><span class="flabel">响度</span><div class="fctrl"><select class="select"><option>-14 LUFS（短视频平台）</option><option>-16 LUFS</option><option>不处理</option></select></div></div>
        <div class="frow"><span class="flabel">画质</span><div class="fctrl"><select class="select"><option>H.264 · CRF 18</option><option>H.265 · CRF 20</option></select></div></div>
        <div class="frow"><span class="flabel">校验</span><div class="fctrl"><div class="fbox">镜头完整性、音画对齐、字幕溢出、响度达标</div></div></div>`,
      cost: '0.00',
      costSub: '本机合成，无额外费用',
      costHint: '预计 1 分 10 秒',
    },
    '成片导出': {
      tag: '输出',
      icon: 'plain',
      fields: `
        <div class="frow"><span class="flabel">文件名</span><div class="fctrl"><input class="finput mono" value="山野咖啡_45s_1080p.mp4" aria-label="文件名"></div></div>
        <div class="frow"><span class="flabel">规格</span><div class="fctrl"><div class="fbox">MP4 · H.264 · 1920×1080 · 30fps · 8 Mbps</div></div></div>
        <div class="frow"><span class="flabel">封面</span><div class="fctrl"><select class="select"><option>自动截取第 03 镜</option><option>上传封面图</option><option>不导出封面</option></select></div></div>
        <div class="frow"><span class="flabel">保存位置</span><div class="fctrl"><div class="fbox">D:\\projects\\山野咖啡\\exports</div></div></div>`,
      cost: '0.00',
      costSub: '导出不产生费用',
      costHint: '预计 42 MB',
    },
  };

  const insBody = document.getElementById('ins-body');
  if (insBody) {
    // 首屏静态属性面板也走同一套模型切换逻辑，先记住类型标签前缀。
    const initialTitleTag = insBody.querySelector('.ins-title .tag');
    if (initialTitleTag) insBody.dataset.baseTag = initialTitleTag.textContent.split(' · ')[0];

    const renderNode = (node) => {
      const cfg = WORKFLOW_NODES[node.getAttribute('data-node')];
      if (!cfg) return;
      const name = node.getAttribute('data-node');
      const tag = cfg.tag;
      insBody.dataset.baseTag = tag.split(' · ')[0];
      insBody.innerHTML = `
        <div class="ins-title"><b>${name}</b><span class="tag info">${cfg.tag}</span></div>
        <div class="ins-sec">${cfg.fields}</div>
        <div class="ins-sec">
          <div class="ins-sec-h"><span>成本与耗时</span><span class="grow"></span><span class="more" id="node-cost-time">${cfg.costHint}</span></div>
          <div class="cost-box">
            <div class="big" id="node-cost-big">¥${cfg.cost}<small id="node-cost-label">${cfg.cost === '0.00' ? '无生成费用' : '预估'}</small></div>
            <div class="sub" id="node-cost-sub">${cfg.costSub}</div>
          </div>
        </div>`;
      const insTag = document.querySelector('.ins-title .tag');
      if (insTag) insTag.textContent = tag;
    };

    // 节点参数里带 data-cost 的模型选项：切本地 / 云时同步成本、节点角标和来源行。
    insBody.addEventListener('change', (event) => {
      const select = event.target.closest('select[data-model-select]');
      if (!select) return;
      const opt = select.options[select.selectedIndex];
      if (!opt || opt.dataset.cost === undefined) return;
      const cost = opt.dataset.cost;
      const big = document.getElementById('node-cost-big');
      if (big) {
        const label = cost === '0.00' ? '本地' : '预估';
        big.innerHTML = `¥${cost}<small>${label}</small>`;
      }
      const sub = document.getElementById('node-cost-sub');
      if (sub) sub.textContent = opt.dataset.note || '';
      const time = document.getElementById('node-cost-time');
      if (time) time.textContent = opt.dataset.time || '';
      const node = document.querySelector('.node.is-sel');
      if (node) {
        const badge = node.querySelector('.node-badge');
        if (badge && opt.dataset.badge) badge.textContent = opt.dataset.badge;
        const nodeCost = node.querySelector('.node-cost');
        if (nodeCost) {
          nodeCost.textContent = `¥${cost}`;
          nodeCost.classList.toggle('free', cost === '0.00');
        }
      }
      const insTag = insBody.querySelector('.ins-title .tag');
      if (insTag) {
        const base = insBody.dataset.baseTag || '';
        const src = opt.dataset.source;
        if (base && src) insTag.textContent = src === 'mixed' ? `${base} · 混合` : `${base} · ${src === 'local' ? '本地' : '云'}`;
      }
      const sourceTags = document.getElementById('node-source-tags');
      if (sourceTags && opt.dataset.source) {
        if (opt.dataset.source === 'local') sourceTags.innerHTML = '<span class="source-tag local">本地 12 镜</span><span class="faint">本地素材不出机</span>';
        else if (opt.dataset.source === 'cloud') sourceTags.innerHTML = '<span class="source-tag cloud">云 12 镜</span><span class="faint">提交前确认素材上传</span>';
        else sourceTags.innerHTML = '<span class="source-tag local">本地 1 镜</span><span class="source-tag cloud">云 11 镜</span><span class="faint">本地素材不出机</span>';
      }
      showToast(`已切换「${node?.getAttribute('data-node') || '节点'}」模型：${opt.textContent}`);
    });

    document.querySelectorAll('.node').forEach((node) => {
      node.addEventListener('click', () => {
        document.querySelectorAll('.node.is-sel').forEach((n) => n.classList.remove('is-sel'));
        node.classList.add('is-sel');
        renderNode(node);
        showToast(`已选中节点「${node.getAttribute('data-node')}」，右侧可编辑参数`);
      });
    });

    // 支持快速查找/链接直接定位到某个节点。
    const nodeParam = new URLSearchParams(location.search).get('node');
    if (nodeParam) {
      const target = Array.from(document.querySelectorAll('.node')).find((n) => n.getAttribute('data-node') === nodeParam);
      if (target) setTimeout(() => target.click(), 0);
    }
  }

  /* ── 分镜板：筛选 + 选中镜头更新详情 ─────────────────────── */
  const sbGrid = document.getElementById('sb-grid');
  if (sbGrid) {
    const cards = Array.from(sbGrid.querySelectorAll('.shot'));
    const filterButtons = Array.from(document.querySelectorAll('[data-filter]'));
    const empty = document.getElementById('sb-empty');
    const sourceFilter = document.getElementById('source-filter');
    let activeState = 'all';

    const applyFilters = () => {
      const source = sourceFilter ? sourceFilter.value : 'all';
      let visible = 0;
      cards.forEach((card) => {
        const match = (activeState === 'all' || card.getAttribute('data-state') === activeState)
          && (source === 'all' || card.getAttribute('data-source') === source);
        card.hidden = !match;
        if (match) visible += 1;
      });
      if (empty) empty.hidden = visible > 0;
      return visible;
    };

    filterButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        filterButtons.forEach((b) => b.classList.remove('is-on'));
        btn.classList.add('is-on');
        activeState = btn.getAttribute('data-filter');
        applyFilters();
        showToast(`已筛选：${btn.textContent.replace(/\\s+/g, ' ').trim()}`);
      });
    });

    if (sourceFilter) {
      sourceFilter.addEventListener('change', () => {
        applyFilters();
        showToast(`已筛选来源：${sourceFilter.options[sourceFilter.selectedIndex].textContent}`);
      });
    }

    const $ = (id) => document.getElementById(id);
    let selectedCard = null;

    // 详情里的提示词改为可直接编辑的文本框，输入即同步回当前卡片。
    const promptBox = $('ins-prompt');
    if (promptBox && promptBox.tagName !== 'TEXTAREA') {
      const textarea = document.createElement('textarea');
      textarea.id = 'ins-prompt';
      textarea.className = 'fbox prompt-edit';
      textarea.rows = 4;
      textarea.spellcheck = false;
      textarea.setAttribute('aria-label', '分镜提示词');
      textarea.value = promptBox.textContent;
      promptBox.replaceWith(textarea);
      textarea.addEventListener('input', () => {
        if (!selectedCard) return;
        selectedCard.dataset.prompt = textarea.value;
        const cardPrompt = selectedCard.querySelector('.shot-prompt');
        if (cardPrompt) cardPrompt.textContent = textarea.value;
      });
    }
    const modelOptionFor = (data) => {
      if (data.source === 'local') return 'local';
      return /即梦/.test(data.model || '') ? 'cloud-jimeng' : 'cloud-keling';
    };
    const syncModelSelect = (data) => {
      const select = $('ins-model-select');
      if (select) select.value = modelOptionFor(data);
    };
    const selectCard = (card) => {
      selectedCard = card;
      cards.forEach((c) => c.classList.remove('is-sel'));
      card.classList.add('is-sel');
      const data = card.dataset;
      const preview = $('ins-preview-frame');
      const thumbSvg = card.querySelector('.shot-thumb > svg');
      if (preview && thumbSvg) preview.innerHTML = thumbSvg.outerHTML;
      if ($('ins-no')) $('ins-no').textContent = `#${data.no}`;
      if ($('ins-title')) $('ins-title').textContent = data.title;
      const st = $('ins-state');
      if (st) {
        const map = { done: ['ok', '已完成'], running: ['run', '生成中'], todo: ['', '待生成'], error: ['err', '失败'] };
        const [cls, label] = map[data.state] || map.todo;
        st.className = `tag ${cls}`;
        st.textContent = label;
      }
      if ($('ins-dur')) $('ins-dur').textContent = data.dur;
      if ($('ins-shot-dur')) $('ins-shot-dur').textContent = data.dur;
      if ($('ins-cam')) $('ins-cam').textContent = data.cam;
      if ($('ins-model')) $('ins-model').textContent = data.source === 'local' ? `${data.model}（本地）` : data.model;
      if ($('ins-source')) $('ins-source').textContent = data.source === 'local' ? '本地 · 不计 API 费用' : '云 · 按量计费';
      if ($('ins-seed')) $('ins-seed').textContent = data.seed;
      if ($('ins-cost')) $('ins-cost').textContent = data.cost;
      const promptField = $('ins-prompt');
      if (promptField) {
        if (promptField.tagName === 'TEXTAREA') promptField.value = data.prompt;
        else promptField.textContent = data.prompt;
      }
      if ($('ins-vo')) $('ins-vo').textContent = data.vo || '—';
      if ($('ins-preview-frame')) $('ins-preview-frame').setAttribute('aria-label', `${data.title} 预览`);
      syncModelSelect(data);
    };

    const modelSelect = $('ins-model-select');
    if (modelSelect) {
      modelSelect.addEventListener('change', () => {
        if (!selectedCard) return;
        const opt = modelSelect.options[modelSelect.selectedIndex];
        if (!opt) return;
        const source = opt.dataset.source;
        const model = opt.dataset.model;
        const cost = opt.dataset.cost;
        // 单镜覆盖只改当前卡片；批量路由仍在工作流/模型页设置。
        selectedCard.dataset.source = source;
        selectedCard.dataset.model = model;
        selectedCard.dataset.cost = cost;
        const chip = selectedCard.querySelector('.model-chip');
        if (chip) {
          chip.textContent = source === 'local' ? `本地 · ${model}` : `云 · ${model}`;
          chip.className = `model-chip ${source}`;
        }
        const shotCost = selectedCard.querySelector('.shot-cost');
        if (shotCost) shotCost.textContent = cost;
        selectCard(selectedCard);
        showToast(`分镜 #${selectedCard.dataset.no} 已切换到${source === 'local' ? '本地' : '云'}模型：${model}`);
      });
    }

    /* 视图切换：分镜板 / 紧凑列表 */
    const viewButtons = Array.from(document.querySelectorAll('.sb-toolbar .seg[aria-label="视图"] button'));
    const setView = (view) => {
      sbGrid.classList.toggle('is-list', view === 'list');
      showToast(view === 'list' ? '已切换为列表视图：适合连续对比与修改' : '已切换为分镜板视图');
    };
    viewButtons.forEach((btn) => {
      btn.addEventListener('click', () => setView(btn.getAttribute('data-view')));
    });

    /* 批量操作：勾选镜头后统一换模型 */
    cards.forEach((card) => {
      const foot = card.querySelector('.shot-foot');
      if (foot && !foot.querySelector('.shot-check')) {
        const label = document.createElement('label');
        label.className = 'shot-check';
        label.title = '选择镜头用于批量操作';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('aria-label', `选择镜头 ${card.dataset.no}`);
        label.appendChild(input);
        foot.prepend(label);
      }
    });
    const getChecked = () => cards.filter((card) => card.querySelector('.shot-check input')?.checked);
    const batchBar = document.createElement('div');
    batchBar.className = 'batch-bar';
    batchBar.id = 'batch-bar';
    batchBar.hidden = true;
    batchBar.innerHTML = '<span>已选 <b id="batch-count">0</b> 镜</span><button class="btn sm" type="button" data-batch="all">全选当前</button><button class="btn sm" type="button" data-batch="local">切到本地 Wan 2.2</button><button class="btn sm" type="button" data-batch="cloud">切到云 · 可灵 1.6</button><span class="grow"></span><button class="btn sm ghost" type="button" data-batch="clear">清空</button>';
    const sbWrap = sbGrid.closest('.sb-wrap') || sbGrid.parentElement;
    sbWrap?.insertBefore(batchBar, sbGrid);
    const updateBatchBar = () => {
      const checked = getChecked();
      const count = document.getElementById('batch-count');
      if (count) count.textContent = String(checked.length);
      batchBar.hidden = checked.length === 0;
    };
    cards.forEach((card) => {
      card.querySelector('.shot-check input')?.addEventListener('change', updateBatchBar);
    });
    batchBar.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-batch]');
      if (!btn) return;
      const action = btn.getAttribute('data-batch');
      if (action === 'all') {
        cards.filter((card) => !card.hidden).forEach((card) => {
          const box = card.querySelector('.shot-check input');
          if (box) box.checked = true;
        });
      } else if (action === 'clear') {
        cards.forEach((card) => {
          const box = card.querySelector('.shot-check input');
          if (box) box.checked = false;
        });
      } else {
        const checked = getChecked();
        if (!checked.length) return;
        const local = action === 'local';
        checked.forEach((card) => {
          // 批量改模型同时更新卡片数据，否则之后再次选中会读回旧值。
          card.dataset.source = local ? 'local' : 'cloud';
          card.dataset.model = local ? 'Wan 2.2' : '可灵 1.6';
          card.dataset.cost = local ? '¥0.00' : '¥2.80';
          const chip = card.querySelector('.model-chip');
          if (chip) {
            chip.textContent = local ? '本地 · Wan 2.2' : '云 · 可灵 1.6';
            chip.className = `model-chip ${card.dataset.source}`;
          }
          const cost = card.querySelector('.shot-cost');
          if (cost) cost.textContent = card.dataset.cost;
        });
        if (selectedCard && checked.includes(selectedCard)) selectCard(selectedCard);
        if (sourceFilter) applyFilters();
        showToast(`已把 ${checked.length} 个镜头切换到${local ? '本地 Wan 2.2' : '云 · 可灵 1.6'}，勾选保留可继续批量操作`);
      }
      updateBatchBar();
    });

    /* 缩略图大图预览：方便逐镜检查细节，支持左右键切换 */
    const previewModal = document.createElement('div');
    previewModal.className = 'pw-modal preview-modal';
    previewModal.hidden = true;
    previewModal.innerHTML = `<div class="pw-dialog preview-dialog" role="dialog" aria-modal="true" aria-label="镜头大图预览">
      <div class="pw-dialog-head"><b id="preview-title">镜头预览</b><span class="tag" id="preview-no"></span><span class="grow"></span><button class="btn sm ghost" type="button" data-preview-close aria-label="关闭预览">✕</button></div>
      <div class="preview-big" id="preview-big"></div>
      <div class="preview-meta">
        <p id="preview-prompt"></p>
        <div class="preview-info"><span class="model-chip" id="preview-model"></span><span class="shot-cost" id="preview-cost"></span><span class="grow"></span><button class="btn sm" type="button" data-preview-prev>← 上一镜</button><button class="btn sm" type="button" data-preview-next>下一镜 →</button></div>
      </div>
    </div>`;
    document.body.appendChild(previewModal);
    let previewCard = null;
    const openPreview = (card) => {
      previewCard = card;
      const data = card.dataset;
      const big = document.getElementById('preview-big');
      const thumbSvg = card.querySelector('.shot-thumb > svg');
      if (big) big.innerHTML = thumbSvg ? thumbSvg.outerHTML : '';
      if (document.getElementById('preview-title')) document.getElementById('preview-title').textContent = data.title;
      if (document.getElementById('preview-no')) document.getElementById('preview-no').textContent = `分镜 #${data.no}`;
      const prompt = document.getElementById('preview-prompt');
      if (prompt) prompt.textContent = data.prompt;
      const model = document.getElementById('preview-model');
      if (model) {
        model.textContent = data.source === 'local' ? `本地 · ${data.model}` : `云 · ${data.model}`;
        model.className = `model-chip ${data.source}`;
      }
      if (document.getElementById('preview-cost')) document.getElementById('preview-cost').textContent = data.cost;
      previewModal.hidden = false;
    };
    const closePreview = () => { previewModal.hidden = true; };
    const stepPreview = (direction) => {
      if (!previewCard) return;
      const visible = cards.filter((card) => !card.hidden);
      const pool = visible.length ? visible : cards;
      const index = pool.indexOf(previewCard);
      const next = pool[(index + direction + pool.length) % pool.length];
      if (!next) return;
      selectCard(next);
      openPreview(next);
      next.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    previewModal.addEventListener('click', (event) => {
      if (event.target === previewModal || event.target.closest('[data-preview-close]')) closePreview();
      else if (event.target.closest('[data-preview-prev]')) stepPreview(-1);
      else if (event.target.closest('[data-preview-next]')) stepPreview(1);
    });
    document.addEventListener('keydown', (event) => {
      if (previewModal.hidden) return;
      if (event.key === 'Escape') closePreview();
      else if (event.key === 'ArrowLeft') stepPreview(-1);
      else if (event.key === 'ArrowRight') stepPreview(1);
    });
    cards.forEach((card) => {
      const thumb = card.querySelector('.shot-thumb');
      if (!thumb) return;
      thumb.title = '点击查看大图';
      thumb.addEventListener('click', (event) => {
        if (event.target.closest('.shot-check, button, input, label')) return;
        selectCard(card);
        openPreview(card);
      });
    });

    cards.forEach((card) => {
      card.addEventListener('click', (event) => {
        if (event.target.closest('.shot-re')) return;
        selectCard(card);
      });
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectCard(card);
        }
      });
    });

    // 首次进入时同步详情面板的模型下拉框，保证直接切换模型也作用于当前镜头。
    const initialCard = sbGrid.querySelector('.shot.is-sel') || cards[0];
    if (initialCard) selectCard(initialCard);

    // 支持快速查找/链接直接定位到镜头或列表视图。
    const params = new URLSearchParams(location.search);
    const shotParam = params.get('shot');
    if (shotParam) {
      const target = cards.find((card) => card.dataset.no === shotParam);
      if (target) {
        selectCard(target);
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
    if (params.get('view') === 'list') {
      sbGrid.classList.add('is-list');
      const listBtn = viewButtons.find((btn) => btn.getAttribute('data-view') === 'list');
      if (listBtn) {
        viewButtons.forEach((button) => button.classList.remove('is-on'));
        listBtn.classList.add('is-on');
      }
    }
  }

  /* ── 模型与供应商：供应商详情 + 接入弹窗 ──────────────────── */
  const providerInsBody = document.getElementById('provider-ins-body');
  if (providerInsBody) {
    const PROVIDERS = {
      comfyui: {
        label: 'ComfyUI',
        title: 'ComfyUI 本地执行器',
        kind: 'local',
        sourceLabel: '本地',
        status: '已连接 · 12ms',
        url: '127.0.0.1:8188',
        device: 'RTX 4090 · 24GB',
        queue: '0 个任务 · 并发 1',
        price: '¥0.00（本机算力）',
        models: ['Wan 2.2 图生视频', 'FLUX.1 关键帧', 'CosyVoice 2 配音'],
        caps: ['文生视频', '图生视频', '首尾帧', '参考图'],
        use: ['#05 已由本地 Wan 2.2 生成，节省 ¥2.80', '默认路由：本地优先，超时或失败自动降级云端'],
        testTitle: '今天 17:35',
        testText: '成功 · 延迟 12ms · 3 个模型可用 · 显存剩余 6GB',
        testToast: 'ComfyUI 连接测试成功：RTX 4090 · 24GB · 3 个模型可用',
        editModal: 'local',
      },
      ollama: {
        label: 'Ollama',
        title: 'Ollama 本地文本模型',
        kind: 'local',
        sourceLabel: '本地',
        status: '已连接 · 18ms',
        url: '127.0.0.1:11434',
        device: 'CPU / GPU 推理',
        queue: '0 个任务 · 并发 1',
        price: '¥0.00（本机算力）',
        models: ['Qwen3-14B', 'DeepSeek-R1-14B'],
        caps: ['文本生成', '分镜拆解', '提示词改写'],
        use: ['当前项目：剧本拆解 / 分镜设计', '默认路由：本地优先'],
        testTitle: '今天 17:35',
        testText: '成功 · 延迟 18ms · 2 个文本模型可用',
        testToast: 'Ollama 连接成功：延迟 18ms · 2 个本地文本模型可用',
        editModal: 'local',
      },
      keling: {
        label: '可灵',
        title: '可灵 AI',
        kind: 'cloud',
        sourceLabel: '云',
        status: '已连接 · 账号可用',
        url: 'api.klingai.com',
        device: '云端 GPU',
        queue: '并发 2 · 队列 0',
        price: '¥2.80/镜（5s · 1080p）',
        models: ['可灵 1.6', '可灵 2.0', '首尾帧'],
        caps: ['文生视频', '图生视频', '首尾帧', '1080p'],
        use: ['当前项目：11 镜使用云端可灵', '失败降级候选：即梦 Seedance（未配置）'],
        testTitle: '今天 17:12',
        testText: '成功 · 鉴权通过 · 配额正常 · 延迟 86ms',
        testToast: '可灵 AI 鉴权成功：账号可用 · 配额正常',
        editModal: 'cloud',
        preset: 'keling',
      },
      doubao: {
        label: '豆包语音',
        title: '豆包语音',
        kind: 'cloud',
        sourceLabel: '云',
        status: '已连接 · 账号可用',
        url: 'openspeech.bytedance.com',
        device: '云端 TTS',
        queue: '并发 2 · 队列 0',
        price: '¥0.30/段',
        models: ['豆包语音 2.0', '林晓 · 温暖女声', '48kHz'],
        caps: ['文本转语音', '多音色', '按段计费'],
        use: ['当前项目：12 段旁白（云）', '可切本地 CosyVoice 2 兜底'],
        testTitle: '今天 17:12',
        testText: '成功 · 鉴权通过 · 音色 3 个',
        testToast: '豆包语音鉴权成功：账号可用 · 音色 3 个',
        editModal: 'cloud',
        preset: 'doubao',
      },
      jimeng: {
        label: '即梦',
        title: '即梦 Seedance',
        kind: 'cloud',
        sourceLabel: '云',
        status: '未配置',
        url: '—',
        device: '云端 GPU',
        queue: '并发 2 · 未启用',
        price: '参考价 ¥1.90/镜',
        models: ['Seedance 1.0', '首尾帧'],
        caps: ['图生视频', '首尾帧'],
        use: ['尚未用于当前项目', '配置后可作为云端降级候选'],
        testTitle: '—',
        testText: '填写 API Key 后可测试连接',
        testToast: '即梦 Seedance 尚未配置，请先填写 API Key',
        editModal: 'cloud',
        preset: 'jimeng',
      },
    };

    const renderProvider = (key) => {
      const p = PROVIDERS[key];
      if (!p) return;
      document.querySelectorAll('.provider[data-provider]').forEach((card) => {
        card.classList.toggle('is-sel', card.getAttribute('data-provider') === key);
      });
      const label = document.getElementById('provider-ins-label');
      if (label) label.textContent = p.label;
      providerInsBody.innerHTML = `
        <div class="ins-title"><b>${p.title}</b><span class="tag ${p.kind === 'local' ? 'info' : 'ok'}">${p.sourceLabel}</span></div>
        <div class="ins-sec">
          <div class="kv"><span>连接状态</span><b>${p.status}</b></div>
          <div class="kv"><span>${p.kind === 'local' ? '地址' : '接入点'}</span><b class="mono">${p.url}</b></div>
          <div class="kv"><span>设备</span><b>${p.device}</b></div>
          <div class="kv"><span>队列 / 并发</span><b>${p.queue}</b></div>
          <div class="kv"><span>计费</span><b>${p.price}</b></div>
        </div>
        <div class="ins-sec">
          <div class="ins-sec-h"><span>${p.kind === 'local' ? '已加载模型' : '可用模型'}</span><span class="grow"></span><span class="more">${p.models.length} 个</span></div>
          <div class="cap-list">${p.models.map((model) => `<span class="model-pill">${model}</span>`).join('')}</div>
          <div class="cap-list">${p.caps.map((cap) => `<span class="source-tag ${p.kind === 'local' ? 'local' : 'cloud'}">${cap}</span>`).join('')}</div>
        </div>
        <div class="ins-sec">
          <div class="ins-sec-h"><span>当前项目使用</span></div>
          <div class="provider-use-list">${p.use.map((line) => `<span>${line}</span>`).join('')}</div>
        </div>
        <div class="ins-sec">
          <div class="ins-sec-h"><span>连接测试</span><span class="grow"></span><span class="more">${p.testTitle}</span></div>
          <div class="fbox">${p.testText}</div>
          <div class="fhint">${p.kind === 'local' ? '本地服务离线时，任务会自动切到云端模型并提示素材上传。' : '密钥不会下发到渲染层；当前计费为参考价，实际以厂商账单为准。'}</div>
        </div>`;
      const editBtn = document.getElementById('provider-edit');
      if (editBtn) {
        editBtn.setAttribute('data-modal', p.editModal || 'local');
        if (p.preset) editBtn.setAttribute('data-provider-preset', p.preset);
        else editBtn.removeAttribute('data-provider-preset');
      }
      const testBtn = document.getElementById('provider-test');
      if (testBtn) testBtn.setAttribute('data-toast', p.testToast);
      const defaultBtn = document.getElementById('provider-default');
      if (defaultBtn) defaultBtn.setAttribute('data-toast', p.kind === 'local' ? '已设为默认本地执行器' : `已设为默认云模型：${p.title}`);
    };

    const providerCards = Array.from(document.querySelectorAll('.provider[data-provider]'));
    providerCards.forEach((card) => {
      card.addEventListener('click', (event) => {
        if (event.target.closest('.switch')) return;
        renderProvider(card.getAttribute('data-provider'));
      });
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          renderProvider(card.getAttribute('data-provider'));
        }
      });
    });
    renderProvider('comfyui');

    document.querySelectorAll('.assign-item select').forEach((select) => {
      select.addEventListener('change', () => {
        const label = select.closest('.assign-item')?.querySelector('.l')?.textContent.replace(/\\s+/g, ' ').trim() || '模型分配';
        showToast(`${label} 已切换：${select.options[select.selectedIndex].textContent}`);
      });
    });

    const policyNames = { 'local-first': '本地优先', 'cloud-first': '云优先', 'manual': '手动' };
    document.querySelectorAll('[data-route-policy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const policy = btn.getAttribute('data-route-policy');
        const assignTag = document.querySelector('.assign-head .tag');
        if (assignTag) {
          assignTag.textContent = policyNames[policy] || btn.textContent;
          assignTag.className = `tag ${policy === 'manual' ? '' : 'ok'}`;
        }
        const note = policy === 'local-first'
          ? '本地优先，失败降级云端'
          : policy === 'cloud-first' ? '优先云端，本地兜底' : '手动选择，不自动降级';
        showToast(`默认路由已切换：${btn.textContent}（${note}）`);
      });
    });

    const modal = document.getElementById('provider-modal');
    if (modal) {
      const modalTitle = document.getElementById('provider-modal-title');
      const modalBadge = document.getElementById('provider-modal-badge');
      const localForm = document.getElementById('form-local');
      const cloudForm = document.getElementById('form-cloud');
      const localKind = document.getElementById('local-kind');
      const localUrl = document.getElementById('local-url');
      const localResult = document.getElementById('local-test-result');
      const cloudProvider = document.getElementById('cloud-provider');
      const cloudKey = document.getElementById('cloud-key');
      const cloudResult = document.getElementById('cloud-test-result');
      let mode = 'local';

      const setForm = (nextMode) => {
        mode = nextMode;
        modalTitle.textContent = mode === 'local' ? '接入本地模型' : '接入云模型';
        modalBadge.textContent = mode === 'local' ? '本地' : '云';
        localForm.hidden = mode !== 'local';
        cloudForm.hidden = mode !== 'cloud';
        localResult.className = 'modal-test';
        localResult.textContent = '';
        cloudResult.className = 'modal-test';
        cloudResult.textContent = '';
      };
      const openModal = (nextMode, preset) => {
        setForm(nextMode === 'cloud' ? 'cloud' : 'local');
        if (mode === 'cloud') {
          if (preset && Array.from(cloudProvider.options).some((option) => option.value === preset)) cloudProvider.value = preset;
          cloudKey.value = '';
        } else {
          localKind.selectedIndex = 0;
          localUrl.value = 'http://127.0.0.1:8188';
        }
        modal.hidden = false;
      };
      const closeModal = () => { modal.hidden = true; };

      document.addEventListener('click', (event) => {
        const trigger = event.target.closest('[data-modal]');
        if (trigger) {
          openModal(trigger.getAttribute('data-modal'), trigger.getAttribute('data-provider-preset') || undefined);
          return;
        }
        if (event.target.closest('[data-modal-close]') || event.target === modal) closeModal();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !modal.hidden) closeModal();
      });

      localKind?.addEventListener('change', () => {
        if (localKind.selectedIndex === 0) localUrl.value = 'http://127.0.0.1:8188';
        else if (localKind.selectedIndex === 1) localUrl.value = 'http://127.0.0.1:11434';
        else localUrl.value = 'http://127.0.0.1:8000';
      });

      document.getElementById('modal-test-btn')?.addEventListener('click', () => {
        if (mode === 'local') {
          const url = localUrl.value.trim();
          if (!url) {
            showToast('请填写本地服务地址');
            return;
          }
          localResult.className = 'modal-test is-on ok';
          localResult.textContent = localKind.selectedIndex === 0
            ? `连接成功 · ${url} · 3 个模型可用 · RTX 4090 24GB`
            : `连接成功 · ${url} · ${localKind.selectedIndex === 1 ? '2 个模型可用 · CPU / GPU 推理' : '1 个模型可用'}`;
          showToast('本地模型连接测试成功');
        } else {
          if (!cloudKey.value.trim()) {
            cloudResult.className = 'modal-test is-on';
            cloudResult.textContent = '尚未填写 API Key';
            showToast('请填写 API Key 后再测试连接');
            return;
          }
          const name = cloudProvider.options[cloudProvider.selectedIndex].textContent;
          cloudResult.className = 'modal-test is-on ok';
          cloudResult.textContent = `鉴权成功 · ${name} · 账号可用 · 配额正常`;
          showToast(`云模型连接测试成功：${name}`);
        }
      });

      document.getElementById('modal-save-btn')?.addEventListener('click', () => {
        if (mode === 'local') {
          const kind = localKind.options[localKind.selectedIndex].textContent.split('（')[0];
          const url = localUrl.value.trim() || '127.0.0.1:8188';
          closeModal();
          showToast(`已接入本地模型：${kind} · ${url}，默认加入本地优先队列`);
          return;
        }
        if (!cloudKey.value.trim()) {
          showToast('请填写 API Key 后再保存');
          return;
        }
        const value = cloudProvider.value;
        const name = cloudProvider.options[cloudProvider.selectedIndex].textContent;
        closeModal();
        if (value === 'jimeng') {
          const jimengCard = document.getElementById('provider-jimeng');
          if (jimengCard) {
            jimengCard.classList.remove('is-off');
            const tag = jimengCard.querySelector('.provider-head .tag');
            if (tag) {
              tag.className = 'tag ok';
              tag.textContent = '已连接';
            }
            const meta = jimengCard.querySelector('.provider-meta');
            if (meta) meta.innerHTML = '<span class="mono">sk-••••••••9c1d</span><span>并发 2</span><span>最近测试 刚刚</span>';
            const button = jimengCard.querySelector('.provider-foot .btn');
            if (button) {
              button.classList.remove('primary');
              button.removeAttribute('data-modal');
              button.removeAttribute('data-provider-preset');
              button.setAttribute('data-toast', '即梦 Seedance 鉴权成功：账号可用 · 参考价 ¥1.90/镜');
              button.textContent = '测试';
            }
          }
          Object.assign(PROVIDERS.jimeng, {
            status: '已连接 · 刚刚',
            url: 'api.jimeng.bytedance.com',
            queue: '并发 2 · 队列 0',
            price: '¥1.90/镜（参考价）',
            testTitle: '刚刚',
            testText: '成功 · 鉴权通过 · 延迟 92ms · 2 个模型可用',
            testToast: '即梦 Seedance 鉴权成功：账号可用 · 参考价 ¥1.90/镜',
          });
          const summary = document.getElementById('model-summary');
          if (summary) summary.innerHTML = '<span class="dot run"></span>本地 2 已连接 · 云 3 已配置';
          const cloudCount = document.getElementById('cloud-model-count');
          if (cloudCount) cloudCount.innerHTML = '3<small>/ 3 已连接</small>';
          const suggestion = document.getElementById('jimeng-suggestion');
          if (suggestion) {
            suggestion.innerHTML = `<span class="who"><i></i>DSH · 建议</span>
          <b>即梦 Seedance</b> 已接入；参考价 ¥1.90/镜，比可灵便宜约 ¥0.90/镜，已加入云端降级候选。
          <div class="msg-actions">
            <button class="btn sm" type="button" data-toast="已将即梦 Seedance 设为云端降级候选">设为降级候选</button>
            <button class="btn sm ghost" type="button" data-toast="已查看即梦 Seedance 模型详情">查看详情</button>
          </div>`;
          }
          renderProvider('jimeng');
          showToast('已接入云模型：即梦 Seedance，已加入云端降级候选');
        } else {
          showToast(`已保存云模型：${name}`);
        }
      });

      // 暴露给快速查找/链接使用：?open=local|cloud 或 ?provider=keling。
      window.__protoOpenProviderModal = openModal;
      const params = new URLSearchParams(location.search);
      if (params.get('open')) openModal(params.get('open'), params.get('preset') || undefined);
      const providerParam = params.get('provider');
      if (providerParam) {
        const target = Array.from(document.querySelectorAll('.provider[data-provider]')).find((card) => card.getAttribute('data-provider') === providerParam);
        if (target) target.click();
      }
    }
  }

  /* ── 成片时间线：点击视频片段联动当前片段详情 ───────────────── */
  const timeline = document.querySelector('.timeline');
  if (timeline) {
    const videoClips = Array.from(timeline.querySelectorAll('.clip.v'));
    const nowHead = document.querySelector('.tl-now-head b');
    const nowTitle = document.querySelector('.tl-now .ins-title b');
    const nowDur = document.querySelector('.tl-now .kv b.mono');
    const nowHint = document.querySelector('.tl-now .fhint');
    const playerChips = Array.from(document.querySelectorAll('.player-top .pchip'));
    const selectClip = (clip) => {
      videoClips.forEach((item) => item.classList.remove('is-sel'));
      clip.classList.add('is-sel');
      const raw = clip.getAttribute('data-toast') || '';
      const parts = raw.split(' · ');
      let no = '';
      let title = '';
      let dur = '';
      if (parts[0]?.startsWith('分镜 ')) {
        no = parts[0].replace('分镜 ', '').replace(/^#/, '').trim();
        title = parts[1] || '';
        const match = (parts[2] || '').match(/[\d.]+s/);
        dur = match ? match[0] : '';
      } else {
        no = '片尾';
        title = parts[0]?.replace(/^片尾包装\s*·\s*/, '') || '片尾包装';
        const match = raw.match(/[\d.]+s/);
        dur = match ? match[0] : '';
      }
      if (nowHead) nowHead.textContent = no === '片尾' ? '片尾包装' : `分镜 #${no}`;
      if (nowTitle) nowTitle.textContent = title || '未命名片段';
      if (nowDur) nowDur.textContent = dur || '—';
      if (nowHint) nowHint.textContent = `已选中片段 #${no}：可在这里替换镜头、重新生成，或拖动片段调整顺序；改动只影响当前片段。`;
      if (playerChips[1]) playerChips[1].textContent = no === '片尾' ? '片尾包装' : `分镜 #${no} · ${title}`;
      document.querySelectorAll('.tl-now-foot .btn').forEach((button) => {
        if (button.textContent.trim() === '重新生成') {
          button.setAttribute('data-toast', `已提交重新生成：${no === '片尾' ? '片尾包装' : `分镜 #${no} · ${title}`}`);
        }
      });
    };
    videoClips.forEach((clip) => clip.addEventListener('click', () => selectClip(clip)));
  }

  /* ── 全局便利：收起 DSH、快速查找（Ctrl+K） ───────────────── */
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    const spacer = topbar.querySelector('.topbar-spacer');
    const bodyEl = document.querySelector('.body');
    const dshBtn = document.createElement('button');
    dshBtn.type = 'button';
    dshBtn.className = 'btn dsh-toggle';
    dshBtn.setAttribute('aria-label', '收起或展开右侧 DSH 面板');
    const setDshHidden = (hidden) => {
      if (bodyEl) bodyEl.classList.toggle('no-dsh', hidden);
      dshBtn.textContent = hidden ? '展开 DSH' : '收起 DSH';
      try { sessionStorage.setItem('protoDshHidden', hidden ? '1' : '0'); } catch { /* 原型在受限环境里不保留状态 */ }
    };
    dshBtn.addEventListener('click', () => setDshHidden(!bodyEl?.classList.contains('no-dsh')));
    if (spacer) topbar.insertBefore(dshBtn, spacer);
    let savedDsh = '0';
    try { savedDsh = sessionStorage.getItem('protoDshHidden') || '0'; } catch { /* ignore */ }
    setDshHidden(savedDsh === '1');

    const cmdBtn = document.createElement('button');
    cmdBtn.type = 'button';
    cmdBtn.className = 'btn cmd-btn';
    cmdBtn.innerHTML = '⌕ <span>快速查找</span><kbd>Ctrl K</kbd>';
    cmdBtn.setAttribute('aria-label', '快速查找（Ctrl+K）');
    cmdBtn.setAttribute('data-cmd-open', '');
    if (spacer) topbar.insertBefore(cmdBtn, spacer);
  }

  const cmdModal = document.createElement('div');
  cmdModal.className = 'pw-modal cmd-modal';
  cmdModal.hidden = true;
  cmdModal.innerHTML = `<div class="cmd-dialog" role="dialog" aria-modal="true" aria-label="快速查找">
    <div class="cmd-input-row"><span class="cmd-ico">⌕</span><input class="cmd-input" id="cmd-input" placeholder="跳转屏幕、镜头、模型或执行操作…" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
    <div class="cmd-results" id="cmd-results"></div>
    <div class="cmd-foot"><span>↑↓ 选择</span><span>Enter 打开</span><span>Ctrl K 打开 / 关闭</span></div>
  </div>`;
  document.body.appendChild(cmdModal);
  const cmdInput = cmdModal.querySelector('#cmd-input');
  const cmdResults = cmdModal.querySelector('#cmd-results');
  const isOn = (page) => location.pathname.endsWith(page);
  const buildCommandItems = () => {
    const items = [];
    const screens = [
      ['工作流', '01 工作流编辑 · 节点与模型路由', 'nodes workflow', '01-workflow.html'],
      ['分镜板', '02 镜头列表 · 批量改模型', 'shots storyboard', '02-storyboard.html'],
      ['成片与导出', '03 时间线 · 导出 MP4', 'timeline export', '03-timeline.html'],
      ['模板与任务', '04 模板 · 运行记录 · 用量', 'templates tasks', '04-templates.html'],
      ['模型与供应商', '05 本地 / 云模型接入与路由', 'models providers local cloud', '05-models.html'],
    ];
    for (const [label, hint, keywords, href] of screens) items.push({ group: '跳转', label, hint, keywords, href });
    document.querySelectorAll('.node[data-node]').forEach((node) => {
      const name = node.getAttribute('data-node');
      items.push({ group: '工作流节点', label: name, hint: '选中并编辑参数', keywords: `node ${name}`, run: () => { if (isOn('01-workflow.html')) node.click(); else location.href = `01-workflow.html?node=${encodeURIComponent(name)}`; } });
    });
    document.querySelectorAll('.shot[data-no]').forEach((card) => {
      const no = card.dataset.no;
      const title = card.dataset.title || '';
      const model = card.dataset.model || '';
      items.push({ group: '分镜镜头', label: `#${no} ${title}`, hint: `${card.dataset.source === 'local' ? '本地' : '云'} · ${model}`, keywords: `shot 镜头 ${no} ${title} ${model}`, run: () => { if (isOn('02-storyboard.html')) { card.click(); card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } else location.href = `02-storyboard.html?shot=${no}`; } });
    });
    document.querySelectorAll('.provider[data-provider]').forEach((card) => {
      const key = card.getAttribute('data-provider');
      const title = card.querySelector('.provider-name b')?.textContent || key;
      const sub = card.querySelector('.provider-name span')?.textContent || '';
      items.push({ group: '模型', label: title, hint: `${card.dataset.source === 'local' ? '本地' : '云'} · ${sub}`, keywords: `model provider ${key} ${title} ${sub}`, run: () => { if (isOn('05-models.html')) card.click(); else location.href = `05-models.html?provider=${encodeURIComponent(key)}`; } });
    });
    items.push({ group: '操作', label: '接入本地模型', hint: '打开 05 并弹出本地接入', keywords: 'local comfyui ollama 本地 接入', run: () => { if (typeof window.__protoOpenProviderModal === 'function') window.__protoOpenProviderModal('local'); else location.href = '05-models.html?open=local'; } });
    items.push({ group: '操作', label: '接入云模型', hint: '填写 API Key 接入云端', keywords: 'cloud api key 云 接入', run: () => { if (typeof window.__protoOpenProviderModal === 'function') window.__protoOpenProviderModal('cloud', 'jimeng'); else location.href = '05-models.html?open=cloud&preset=jimeng'; } });
    items.push({ group: '操作', label: '配置即梦 Seedance', hint: '未配置 → 填写 API Key', keywords: 'jimeng seedance 即梦 配置', run: () => { if (typeof window.__protoOpenProviderModal === 'function') window.__protoOpenProviderModal('cloud', 'jimeng'); else location.href = '05-models.html?open=cloud&preset=jimeng'; } });
    return items;
  };
  let visibleCommands = [];
  let commandIndex = 0;
  const runCommand = (item) => {
    cmdModal.hidden = true;
    if (item.run) item.run();
    else if (item.href) location.href = item.href;
  };
  const renderCommands = (query) => {
    const q = query.trim().toLowerCase();
    const all = buildCommandItems();
    visibleCommands = q ? all.filter((item) => `${item.label} ${item.hint || ''} ${item.keywords || ''}`.toLowerCase().includes(q)) : all;
    commandIndex = 0;
    if (!visibleCommands.length) {
      cmdResults.innerHTML = '<div class="cmd-empty">没有匹配的屏幕、镜头、模型或操作</div>';
      return;
    }
    let html = '';
    let lastGroup = '';
    visibleCommands.forEach((item, index) => {
      if (item.group !== lastGroup) {
        html += `<div class="cmd-group">${item.group}</div>`;
        lastGroup = item.group;
      }
      html += `<button type="button" class="cmd-item${index === 0 ? ' is-on' : ''}" data-cmd-index="${index}"><b>${item.label}</b><span>${item.hint || ''}</span></button>`;
    });
    cmdResults.innerHTML = html;
  };
  const moveCommand = (delta) => {
    if (!visibleCommands.length) return;
    commandIndex = (commandIndex + delta + visibleCommands.length) % visibleCommands.length;
    cmdResults.querySelectorAll('.cmd-item').forEach((row, index) => row.classList.toggle('is-on', index === commandIndex));
    cmdResults.querySelector('.cmd-item.is-on')?.scrollIntoView({ block: 'nearest' });
  };
  const openCommands = () => {
    cmdModal.hidden = false;
    cmdInput.value = '';
    renderCommands('');
    setTimeout(() => cmdInput.focus(), 0);
  };
  const closeCommands = () => { cmdModal.hidden = true; };
  document.querySelector('[data-cmd-open]')?.addEventListener('click', openCommands);
  cmdInput.addEventListener('input', () => renderCommands(cmdInput.value));
  cmdResults.addEventListener('click', (event) => {
    const row = event.target.closest('[data-cmd-index]');
    if (!row) return;
    const item = visibleCommands[Number(row.getAttribute('data-cmd-index'))];
    if (item) runCommand(item);
  });
  cmdModal.addEventListener('click', (event) => {
    if (event.target === cmdModal) closeCommands();
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (cmdModal.hidden) openCommands(); else closeCommands();
      return;
    }
    if (cmdModal.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeCommands();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveCommand(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveCommand(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = visibleCommands[commandIndex];
      if (item) runCommand(item);
    }
  });
})();
