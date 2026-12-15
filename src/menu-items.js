export const CREATE_ITEMS = [
  { key: 'new-calendar', label: '新建日历' },
  { key: 'new-note', label: '新建便签' },
  { key: 'new-music', label: '新建音乐' },
];

export const BOX_VIEW_ITEMS = [
  { key: 'sm', label: '小图标' },
  { key: 'lg', label: '中图标' },
  { key: 'xl', label: '大图标' },
  { key: 'list', label: '列表' },
];

export const BOX_SORT_ITEMS = [
  { key: 'name', label: '名称' },
  { key: 'kind', label: '类型' },
  { key: 'time', label: '修改时间' },
  { key: 'manual', label: '手动顺序' },
];

/** 桌面命名空间项目:它们不是文件,不能真的移动进文件夹,只能作为虚拟条目挂进格子。 */
export const SYSTEM_ICON_ITEMS = [
  { key: 'thispc', label: '此电脑', shell: 'shell:MyComputerFolder' },
  { key: 'network', label: '网络', shell: 'shell:NetworkPlacesFolder' },
  { key: 'controlpanel', label: '控制面板', shell: 'shell:ControlPanelFolder' },
  { key: 'recyclebin', label: '回收站', shell: 'shell:RecycleBinFolder' },
  { key: 'user', label: '用户文件夹', shell: 'shell:UsersFilesFolder' },
];
