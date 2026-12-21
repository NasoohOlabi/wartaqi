function attribute(element, name) {
  return element.attributes.find((item) => item.name?.name === name)
}

function literal(value) {
  const expression = value?.type === 'JSXExpressionContainer' ? value.expression : value
  return expression?.value
}

function hasValue(value) {
  const expression = value?.type === 'JSXExpressionContainer' ? value.expression : value
  if (!expression || expression.type === 'JSXEmptyExpression') return false
  if (expression.type !== 'Literal') return true
  const text = expression.value
  return typeof text === 'number' || (typeof text === 'string' && Boolean(text.trim()))
}

const fields = new Set(['input', 'textarea', 'select'])
const buttons = new Set(['button', 'Button', 'Toggle'])

// Check the local button and field patterns while allowing names provided by
// expressions, component children and forwarded props.
function checkLabels(context) {
  const icons = new Set(['svg'])
  const iconNamespaces = new Set()
  const labelledIds = new Set()
  const controls = []

  function canNameControl(node) {
    if (node.type === 'JSXText') return Boolean(node.value.trim())
    if (node.type === 'JSXExpressionContainer') return canNameControl(node.expression)
    if (node.type === 'ConditionalExpression')
      return canNameControl(node.consequent) || canNameControl(node.alternate)
    if (node.type === 'JSXFragment') return node.children.some(canNameControl)
    if (node.type !== 'JSXElement') return hasValue(node)

    const element = node.openingElement
    const name = element.name
    if (['true', true].includes(literal(attribute(element, 'aria-hidden')?.value))) return false
    if (icons.has(name.name) || iconNamespaces.has(name.object?.name)) return false
    if (name.name === 'img') return hasValue(attribute(element, 'alt')?.value)
    if (!name.name || /^[A-Z]/.test(name.name)) return true
    return node.children.some(canNameControl)
  }

  function labelTarget(value) {
    if (!hasValue(value)) return null
    const text = literal(value)
    return typeof text === 'string'
      ? JSON.stringify(text)
      : context.sourceCode.getText(value.expression)
  }

  return {
    ImportDeclaration(node) {
      if (node.source.value !== 'lucide-react') return
      for (const specifier of node.specifiers) {
        const target = specifier.type === 'ImportNamespaceSpecifier' ? iconNamespaces : icons
        target.add(specifier.local.name)
      }
    },
    JSXElement(node) {
      const element = node.openingElement
      const tag = element.name.name
      if (tag === 'label') {
        const target = labelTarget(attribute(element, 'htmlFor')?.value)
        if (target) labelledIds.add(target)
      }
      if (fields.has(tag) || buttons.has(tag)) controls.push(node)
    },
    'Program:exit'() {
      for (const node of controls) {
        const element = node.openingElement
        const tag = element.name.name
        const attr = (name) => attribute(element, name)
        if (
          hasValue(attr('aria-label')?.value) ||
          hasValue(attr('aria-labelledby')?.value) ||
          element.attributes.some((item) => item.type === 'JSXSpreadAttribute')
        )
          continue

        if (buttons.has(tag)) {
          if (!node.children.some(canNameControl))
            context.report({ node, message: 'Give this button a localized accessible name.' })
          continue
        }

        const type = literal(attr('type')?.value)
        const hidden = attr('hidden')
        if (
          type === 'hidden' ||
          (hidden && (hidden.value === null || literal(hidden.value) === true))
        )
          continue
        if (
          hasValue(attr('title')?.value) ||
          (tag === 'input' &&
            (type === 'submit' ||
              type === 'reset' ||
              (type === 'image' && hasValue(attr('alt')?.value)) ||
              (type === 'button' && hasValue(attr('value')?.value))))
        )
          continue
        const target = labelTarget(attr('id')?.value)
        if (target && labelledIds.has(target)) continue
        let parent = node.parent
        while (parent && parent.openingElement?.name.name !== 'label') parent = parent.parent
        if (parent) continue
        context.report({
          node,
          message: 'Name this field using a label, aria-label or aria-labelledby.',
        })
      }
    },
  }
}

export default { meta: { name: 'wartaqi' }, rules: { 'control-labels': { create: checkLabels } } }
