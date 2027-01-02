/**
 * 面板注册表 —— 新界面「数据流 Deck」的唯一数据源。
 *
 * 一份声明同时喂给三处：
 *   1）功能区（左侧树）—— 按 group 分组、可折叠；
 *   2）搜索栏 —— label / en / keywords / 拼音 全部参与匹配；
 *   3）面板窗口 —— kind:'panel' 的条目会在独立窗口里打开（系统状态 / 软件日志 / 软件状态）。
 *
 * 这里只放纯数据 + 纯函数，不碰 DOM，也不碰 window.aurostrand，
 * 好让 test/ 下的 node 测试直接 import 来验搜索行为。
 */

export const GROUPS = [
  { id: 'launch', label: '启动', en: 'Launch', hint: '开游戏、选版本、下本体' },
  { id: 'content', label: '内容', en: 'Library', hint: 'Mod、资源包、存档' },
  { id: 'link', label: '联机', en: 'Link', hint: '局域网、开服、语音' },
  { id: 'system', label: '系统', en: 'System', hint: '状态、日志、设置' },
];

/**
 * 条目字段：
 *   id       唯一键
 *   group    所属功能区
 *   label    中文主标题（搜索时也吃拼音）
 *   en       英文名（英文搜索的主入口）
 *   route    页面路由（有 route 就在主面板里切页）
 *   panel    面板种类（有 panel 就开独立窗口，不看 route）
 *   focus    进页面后要滚到并高亮的文字（设置类条目用，按 .setting-label strong 里的文字匹配）
 *   keywords 额外同义词，中英混排都行
 */
export const ITEMS = [
  // ── 启动 ─────────────────────────────────────────────
  {
    id: 'home',
    group: 'launch',
    label: '指挥台',
    en: 'Home',
    route: 'home',
    icon: 'home',
    desc: '总览：当前版本、最近启动、快捷入口',
    keywords: ['首页', '主面板', '总览', '启动页', '启动器首页', 'dashboard', 'overview', 'start'],
  },
  {
    id: 'versions',
    group: 'launch',
    label: '版本库',
    en: 'Versions',
    route: 'versions',
    icon: 'layers',
    desc: '安装、修复、删除；启动参数与 Java 归属',
    keywords: ['版本管理', '版本', '启动', '安装', '修复', 'instance', 'version', 'install', 'repair'],
  },
  {
    id: 'download',
    group: 'launch',
    label: '下载站',
    en: 'Downloads',
    route: 'download',
    icon: 'download',
    desc: '原版与加载器本体下载',
    keywords: ['下载中心', '下载', '本体', '加载器', 'fabric', 'forge', 'neoforge', 'quilt', 'vanilla'],
  },

  // ── 内容 ─────────────────────────────────────────────
  {
    id: 'mods',
    group: 'content',
    label: 'Mod 仓',
    en: 'Mods',
    route: 'mods',
    icon: 'puzzle',
    desc: '安装、启停、Modrinth 检索',
    keywords: ['模组', 'mod', 'modrinth', '插件'],
  },
  {
    id: 'assets',
    group: 'content',
    label: '素材舱',
    en: 'Assets',
    route: 'assets',
    icon: 'box',
    desc: '资源包与光影，zip 直接装',
    keywords: ['资源包', '光影', '材质', 'shader', 'resource pack', 'texture'],
  },
  {
    id: 'saves',
    group: 'content',
    label: '存档匣',
    en: 'Saves',
    route: 'saves',
    icon: 'map',
    desc: '导入、导出、一键备份',
    keywords: ['存档', '地图', '备份存档', 'world', 'save', 'backup'],
  },

  // ── 联机 ─────────────────────────────────────────────
  {
    id: 'multiplayer',
    group: 'link',
    label: '联机',
    en: 'Multiplayer',
    route: 'multiplayer',
    icon: 'signal',
    desc: '局域网发现、直连、虚拟局域网（EasyTier）',
    keywords: ['局域网', '联机', '房间', '直连', 'lan', 'join', 'easytier', 'zerotier', 'tailscale'],
  },
  {
    id: 'server',
    group: 'link',
    label: '开服',
    en: 'Server',
    route: 'server',
    icon: 'server',
    desc: '本机开服务器、端口与防火墙',
    keywords: ['服务器', '开服', '端口', 'server', 'port', 'firewall'],
  },
  {
    id: 'voice',
    group: 'link',
    label: '语音',
    en: 'Voice',
    route: 'voice',
    icon: 'mic',
    desc: '独立窗口、边玩边聊、F9 热键',
    keywords: ['语音', '开麦', '通话', 'voice', 'mic', 'opus'],
  },

  // ── 系统（页面 + 独立面板 + 设置项）───────────────────
  {
    id: 'panel-status',
    group: 'system',
    label: '系统状态',
    en: 'System status',
    panel: 'status',
    icon: 'cpu',
    desc: '整机 CPU / 内存 / 磁盘 / 网络吞吐，独立面板窗口',
    keywords: ['系统', '状态', '性能', 'cpu', 'memory', 'disk', 'telemetry', 'status'],
  },
  {
    id: 'panel-logs',
    group: 'system',
    label: '软件日志',
    en: 'Logs',
    panel: 'logs',
    icon: 'clock',
    desc: '启动器自身运行日志（launcher.log），支持级别过滤',
    keywords: ['日志', 'log', 'launcher.log', '排错', 'trace'],
  },
  {
    id: 'panel-tele',
    group: 'system',
    label: '进程遥测',
    en: 'Processes',
    panel: 'tele',
    icon: 'layers',
    desc: '启动器主进程 / 渲染 / GPU / 工具进程占用，以及游戏运行状态',
    keywords: ['进程', '遥测', 'process', 'electron', 'cpu', 'mem', '游戏', '独立窗口'],
  },
  {
    id: 'panel-trace',
    group: 'system',
    label: '游戏日志',
    en: 'Game log',
    panel: 'trace',
    icon: 'zap',
    desc: '最近一次 Minecraft 运行的输出日志，实时跟随（实例 logs）',
    keywords: ['游戏日志', 'game log', 'minecraft', 'latest.log', 'aurostrand', '实时', '日志', '独立窗口'],
  },
  {
    id: 'panel-app',
    group: 'system',
    label: '软件状态',
    en: 'App state',
    panel: 'app',
    icon: 'shield',
    desc: '进程、版本、路径、配置摘要，独立面板窗口',
    keywords: ['进程', '版本信息', 'about app', 'runtime', 'pid', 'state'],
  },
  {
    id: 'settings',
    group: 'system',
    label: '设置',
    en: 'Settings',
    route: 'settings',
    icon: 'settings',
    desc: '账号、Java、下载、语音、更新',
    keywords: ['配置', '选项', 'settings', 'config', 'preferences'],
  },
  {
    id: 'about',
    group: 'system',
    label: '关于',
    en: 'About',
    route: 'about',
    icon: 'info',
    desc: '版本、开源许可、致谢',
    keywords: ['关于本作', '版本', '许可', 'license', 'credits', 'about'],
  },

  // ── 设置项（搜索直达，进设置页后滚到对应那一行）───────
  {
    id: 'set-player',
    group: 'system',
    label: '玩家名',
    en: 'Player name',
    route: 'settings',
    focus: '玩家名',
    desc: '离线登录用的名字',
    keywords: ['昵称', '账号', 'username', 'player'],
  },
  {
    id: 'set-game-dir',
    group: 'system',
    label: '游戏目录',
    en: 'Game directory',
    route: 'settings',
    focus: '游戏目录',
    desc: '.minecraft 所在位置',
    keywords: ['目录', '路径', 'game dir', 'minecraft dir'],
  },
  {
    id: 'set-mem',
    group: 'system',
    label: '最大内存',
    en: 'Max memory',
    route: 'settings',
    focus: '最大内存',
    desc: '给游戏分配的堆上限',
    keywords: ['内存', 'memory', 'xmx', 'ram', 'heap'],
  },
  {
    id: 'set-jvm',
    group: 'system',
    label: 'JVM 参数',
    en: 'JVM args',
    route: 'settings',
    focus: 'JVM 参数',
    desc: '额外 JVM 启动参数',
    keywords: ['java 参数', 'jvm', 'gc', 'zgc', 'g1'],
  },
  {
    id: 'set-window',
    group: 'system',
    label: '窗口尺寸',
    en: 'Game resolution',
    route: 'settings',
    focus: '窗口尺寸',
    desc: '游戏内分辨率',
    keywords: ['分辨率', 'resolution', 'width', 'height'],
  },
  {
    id: 'set-java',
    group: 'system',
    label: 'Java 运行时',
    en: 'Java runtime',
    route: 'settings',
    focus: '当前 Java',
    desc: '选择或自动下载 Java',
    keywords: ['java', 'jre', 'jdk', 'temurin', '运行时'],
  },
  {
    id: 'set-source',
    group: 'system',
    label: '下载源',
    en: 'Download source',
    route: 'settings',
    focus: '下载源',
    desc: '镜像 / 官方 / 自动',
    keywords: ['镜像', 'bmclapi', 'mojang', 'mirror', 'source'],
  },
  {
    id: 'set-concurrency',
    group: 'system',
    label: '并发下载数',
    en: 'Download concurrency',
    route: 'settings',
    focus: '并发下载数',
    desc: '并行连接数',
    keywords: ['并发', '线程', 'concurrency', 'threads'],
  },
  {
    id: 'set-engine',
    group: 'system',
    label: '下载引擎',
    en: 'Download engine',
    route: 'settings',
    focus: '下载引擎',
    desc: 'aria2 或内置分片',
    keywords: ['aria2', '下载器', 'engine'],
  },
  {
    id: 'set-update',
    group: 'system',
    label: '自动更新',
    en: 'Updates',
    route: 'settings',
    focus: '更新',
    desc: '更新源与自动检查',
    keywords: ['更新', 'updater', 'ota', '升级'],
  },
];

/** 按功能区取条目（保持声明顺序）。 */
export function itemsOfGroup(groupId, items = ITEMS) {
  return items.filter((item) => item.group === groupId);
}

/** 条目→关键字总集（给搜索内核用）。 */
export function searchFields(item) {
  return [item.label, item.en, item.desc ? '' : '', ...(item.keywords || [])].filter(Boolean);
}

/**
 * 搜索框里点中一条之后要做什么：
 *   { type: 'route', route, focus }  在主面板切页（focus 用于设置项定位）
 *   { type: 'panel', panel }         开独立面板窗口
 */
export function targetOf(item) {
  if (!item) return null;
  if (item.panel) return { type: 'panel', panel: item.panel };
  if (item.route) return { type: 'route', route: item.route, focus: item.focus || '' };
  return null;
}
