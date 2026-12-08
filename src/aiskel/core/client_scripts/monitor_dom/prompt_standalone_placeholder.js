const _phClean = (val) => String(val || '').replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '');
const _phNorm = (val) => _phClean(val).replace(/[\s\u00A0\u3000]+/g, ' ').trim().toLowerCase();
const _phKey = (val) => _phNorm(val).replace(/([^\x00-\x7F])\s+([A-Za-z0-9])/g, '$1$2').replace(/([A-Za-z0-9])\s+([^\x00-\x7F])/g, '$1$2');
const _normText = _phNorm(__TEXT_VAR__);
if (!_normText) return true;
const _target = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(__EL_VAR__) : __EL_VAR__;
const _isElemLike = (node) => Boolean(node && (node.nodeType === 1 || (node.nodeType === undefined && typeof node.getAttribute === 'function')));
if (!_isElemLike(_target)) return false;
const _isGeminiNode = (node) => Boolean(
  _isElemLike(node) && (
    (node.classList && (node.classList.contains('ql-editor') || node.classList.contains('ql-blank'))) ||
    (typeof node.matches === 'function' && node.matches('rich-textarea')) ||
    (typeof node.closest === 'function' && node.closest('rich-textarea, input-area-v2, .input-area-container, input-container'))
  )
);
const _isBlankQuill = Boolean(_target.classList && _target.classList.contains('ql-blank'));
const _isGeminiCtx = _isGeminiNode(_target) || _isGeminiNode(__EL_VAR__);
const _candidates = [];
const _pushAttr = (node, attr) => {
  if (!node || typeof node.getAttribute !== 'function') return;
  const val = node.getAttribute(attr);
  if (val) _candidates.push(val);
};
const _nodes = [_target];
if (__EL_VAR__ && __EL_VAR__ !== _target) _nodes.push(__EL_VAR__);
const _richHost = typeof _target.closest === 'function' ? _target.closest('rich-textarea') : null;
if (_richHost && !_nodes.includes(_richHost)) _nodes.push(_richHost);
for (const _node of _nodes) {
  _pushAttr(_node, 'placeholder');
  _pushAttr(_node, 'data-placeholder');
  _pushAttr(_node, 'aria-placeholder');
  if (_isBlankQuill || _isGeminiCtx) _pushAttr(_node, 'aria-label');
}
if (_isBlankQuill || _isGeminiCtx) {
  for (const _ph of __KNOWN_GEMINI_PROMPT_PLACEHOLDERS__) _candidates.push(_ph);
}
const _textKey = _phKey(_normText);
return _candidates.some((_ph) => {
  const _candNorm = _phNorm(_ph);
  if (!_candNorm) return false;
  if (_normText === _candNorm) return true;
  const _candKey = _phKey(_candNorm);
  return Boolean(_candKey && _textKey === _candKey);
});
