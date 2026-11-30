// Test helper: reads a CloudFormation YAML template with js-yaml (short-form tags such as !Ref and !Sub) and
// evaluates the intrinsic functions this template uses, so tests can compare the resolved policy documents
// with the reviewed JSON files. Nothing here talks to AWS.
import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'

const SHORT_TAGS = [
  ['Ref', 'Ref'],
  ['Sub', 'Fn::Sub'],
  ['GetAtt', 'Fn::GetAtt'],
  ['If', 'Fn::If'],
  ['Not', 'Fn::Not'],
  ['Equals', 'Fn::Equals'],
  ['And', 'Fn::And'],
  ['Or', 'Fn::Or'],
  ['Join', 'Fn::Join'],
  ['Select', 'Fn::Select'],
  ['Split', 'Fn::Split'],
]

const types = []
for (const [tag, fn] of SHORT_TAGS) {
  for (const kind of ['scalar', 'sequence', 'mapping']) {
    types.push(
      new yaml.Type(`!${tag}`, {
        kind,
        // !GetAtt A.B is the one scalar form that means a list: [A, B]
        construct: (data) =>
          tag === 'GetAtt' && typeof data === 'string'
            ? { [fn]: [data.slice(0, data.indexOf('.')), data.slice(data.indexOf('.') + 1)] }
            : { [fn]: data },
      }),
    )
  }
}

export const CFN_SCHEMA = yaml.DEFAULT_SCHEMA.extend(types)

export function loadTemplate(path) {
  return yaml.load(readFileSync(path, 'utf8'), { schema: CFN_SCHEMA })
}

export const NOVALUE = Symbol('AWS::NoValue')

export const PSEUDO = {
  'AWS::AccountId': '679289940597',
  'AWS::Region': 'ap-southeast-2',
  'AWS::StackName': 'ai-workboard-labs',
  'AWS::Partition': 'aws',
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Default value of every parameter that has one, as strings (CloudFormation passes parameters as strings). */
export function defaultParams(template) {
  const out = {}
  for (const [name, def] of Object.entries(template.Parameters ?? {})) {
    if ('Default' in def) out[name] = String(def.Default)
  }
  return out
}

/**
 * Evaluates a template fragment. `params` maps parameter names to string values. Resource references come back
 * as the text "REF:<Name>" and attribute reads as "GETATT:<Name>.<Attr>", so tests can see what points where.
 */
export function resolve(template, node, params) {
  const conds = {}
  const cond = (name) => {
    if (!(name in conds)) conds[name] = evalNode(template.Conditions[name])
    return conds[name]
  }
  const evalNode = (n) => {
    if (Array.isArray(n)) return n.map(evalNode).filter((x) => x !== NOVALUE)
    if (!isObj(n)) return n
    const keys = Object.keys(n)
    if (keys.length === 1) {
      const k = keys[0]
      const v = n[k]
      switch (k) {
        case 'Ref': {
          if (v === 'AWS::NoValue') return NOVALUE
          if (v in PSEUDO) return PSEUDO[v]
          if (v in params) return params[v]
          if (template.Resources?.[v]) return `REF:${v}`
          throw new Error(`Unknown Ref ${v}`)
        }
        case 'Fn::GetAtt':
          return `GETATT:${v.join('.')}`
        case 'Fn::Sub': {
          const [str, extra] = typeof v === 'string' ? [v, {}] : v
          const vars = {}
          for (const [ek, ev] of Object.entries(extra)) vars[ek] = evalNode(ev)
          return str.replace(/\$\{([^}]+)\}/g, (_, name) => {
            // "${!text}" is how CloudFormation writes a literal "${text}" (IAM policy variables such as aws:PrincipalTag).
            if (name.startsWith('!')) return `\${${name.slice(1)}}`
            if (name in vars) return vars[name]
            if (name in PSEUDO) return PSEUDO[name]
            if (name in params) return params[name]
            if (name.includes('.')) return `GETATT:${name}`
            if (template.Resources?.[name]) return `REF:${name}`
            throw new Error(`Unknown Sub variable ${name}`)
          })
        }
        case 'Fn::If': {
          const [c, a, b] = v
          return evalNode(cond(c) ? a : b)
        }
        case 'Fn::Equals': {
          const [a, b] = v.map(evalNode)
          return String(a) === String(b)
        }
        case 'Fn::Not':
          return !evalNode(v[0])
        case 'Fn::And':
          return v.every((x) => evalNode(x))
        case 'Fn::Or':
          return v.some((x) => evalNode(x))
        case 'Fn::Join': {
          const [sep, list] = v
          return evalNode(list).join(sep)
        }
        case 'Fn::Select': {
          const [i, list] = v
          return evalNode(list)[Number(evalNode(i))]
        }
        case 'Fn::Split': {
          const [sep, str] = v
          return String(evalNode(str)).split(sep)
        }
        case 'Condition':
          return cond(v)
        default:
      }
    }
    const out = {}
    for (const [k, val] of Object.entries(n)) {
      const r = evalNode(val)
      if (r !== NOVALUE) out[k] = r
    }
    return out
  }
  return evalNode(node)
}

/** Every resource, parameter or attribute reference inside a raw (unresolved) fragment. */
export function collectRefs(node, into = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => collectRefs(n, into))
  else if (isObj(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'Ref' && typeof v === 'string') into.add(v)
      else if (k === 'Fn::GetAtt') into.add(v[0])
      else if (k === 'Fn::Sub') {
        const str = typeof v === 'string' ? v : v[0]
        const local = typeof v === 'string' ? {} : v[1]
        for (const m of str.matchAll(/\$\{([^}!]+)\}/g)) {
          const name = m[1].split('.')[0]
          if (!(name in local)) into.add(name)
        }
        if (typeof v !== 'string') collectRefs(v[1], into)
      } else if (k === 'Fn::If') {
        into.add(`condition:${v[0]}`)
        collectRefs(v.slice(1), into)
      } else collectRefs(v, into)
    }
  }
  return into
}

/** IAM-style wildcard match: * is any run of characters, ? is one character. */
export function globMatch(pattern, text) {
  const re = new RegExp(
    `^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`,
  )
  return re.test(text)
}
