// 在发起网络请求前，渲染层和主进程使用相同的意图边界。
export function reviewIntent(text = '') {
  const compare = /对比|比较|比版本|版本变化|差异|改了|变了/.test(text);
  const refs = /查漏|缺件|漏交|少了|漏了|少东西|缺少|缺什么|缺附件|够不够|齐不齐|齐全|带齐|没给|没带|遗漏|漏发|漏掉|引用/.test(text);
  const tasks = /待办|行动项|跟进事项|提取行动/.test(text) && !/(?:不用|不要|别|无需|不)[^，。]{0,6}(?:待办|行动项|跟进事项)/.test(text);
  const active = refs || /只(?:需|要)?(?:对比|比较|看差异)/.test(text) || /本地核对|只比版本/.test(text) || (compare && tasks) || /交接核对|核对交接|交接资料|交接材料|交接文件|交接包|(?:交接|交付|发给客户).*(?:核对|检查|缺|漏|齐|对比|变化|过一遍)|(?:检查|核对|看看|帮我看).*?(?:交接|交付)/.test(text);
  const onlyRefs = /只(?:需|要)?(?:查漏|查缺|核对引用|检查附件|看缺件)|(?:不用|不要|别|无需|不)(?:再)?(?:对比|比较|比版本)/.test(text);
  const onlyVersions = /只(?:需|要)?(?:对比|比较|比版本|看差异)|(?:不用|不要|别|无需|不)(?:查漏|核对引用)/.test(text);
  const focus = onlyRefs ? 'references' : onlyVersions ? 'versions' : compare && refs ? 'both'
    : compare && tasks ? 'versions' : undefined;
  return {active,focus,tasks:tasks && !onlyRefs,local:/^(?:本地)?交接核对[。！!]?$|仅本地|只在本机|不要联网|不联网|本地核对|本地交接|不发给模型|不使用模型/.test(text)};
}
// 导出只准备本机预览。选择位置和保存始终由用户发起。
export function manifestIntent(text='') {
  if (!/(?:交接|交付|校验|文件|哈希)清单/.test(text)) return '';
  if (/导入|复核|核验|验收|校验收到/.test(text)) return 'receive';
  if (/生成|创建|制作|准备|导出|做一份|^交接清单$/.test(text)) return 'preview';
  return '';
}
export const isHandoffRequest = text => reviewIntent(text).active;
