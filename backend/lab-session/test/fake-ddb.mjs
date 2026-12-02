// In-memory stand-in for the low-level DynamoDB client. It really evaluates the condition and update
// expressions the store sends (a small subset: attribute_exists, attribute_not_exists, comparisons,
// AND, OR, SET a = b + :v, ADD), and it is as strict as DynamoDB about unused or undefined aliases, so a
// typo in an expression fails a test. Not shipped in the Lambda zip.

function toAv(value) {
  return typeof value === 'number' ? { N: String(value) } : { S: String(value) }
}

function fromAv(av) {
  if (av && 'S' in av) return av.S
  if (av && 'N' in av) return Number(av.N)
  throw new Error('unsupported attribute value')
}

const keyOf = (key) => `${fromAv(key.pk)}|${fromAv(key.sk)}`

function tokenize(text) {
  const tokens = []
  const re = /\s*(<=|>=|<>|=|<|>|\(|\)|,|\+|attribute_not_exists|attribute_exists|AND|OR|SET|ADD|#\w+|:\w+)/y
  let pos = 0
  while (pos < text.length) {
    re.lastIndex = pos
    const m = re.exec(text)
    if (!m) {
      if (/^\s*$/.test(text.slice(pos))) break
      throw new Error(`cannot parse expression near "${text.slice(pos, pos + 12)}"`)
    }
    tokens.push(m[1])
    pos = re.lastIndex
  }
  return tokens
}

function makeScope(names = {}, values = {}) {
  const usedNames = new Set()
  const usedValues = new Set()
  return {
    usedNames,
    usedValues,
    name(token) {
      if (!(token in names)) throw new Error(`undefined name alias ${token}`)
      usedNames.add(token)
      return names[token]
    },
    value(token) {
      if (!(token in values)) throw new Error(`undefined value alias ${token}`)
      usedValues.add(token)
      return fromAv(values[token])
    },
    names,
    values,
  }
}

function evalCondition(expr, item, scope) {
  if (!expr) return true
  const tokens = tokenize(expr)
  let i = 0
  const peek = () => tokens[i]
  const next = () => tokens[i++]
  const operand = () => {
    const t = next()
    if (t.startsWith('#')) {
      const attr = scope.name(t)
      return item ? item[attr] : undefined
    }
    if (t.startsWith(':')) return scope.value(t)
    throw new Error(`bad operand ${t}`)
  }
  function atom() {
    const t = peek()
    if (t === 'attribute_not_exists' || t === 'attribute_exists') {
      next()
      if (next() !== '(') throw new Error('expected (')
      const attr = scope.name(next())
      if (next() !== ')') throw new Error('expected )')
      const exists = Boolean(item) && item[attr] !== undefined
      return t === 'attribute_exists' ? exists : !exists
    }
    const left = operand()
    const op = next()
    const right = operand()
    if (left === undefined || right === undefined) return false
    switch (op) {
      case '<':
        return left < right
      case '<=':
        return left <= right
      case '>':
        return left > right
      case '>=':
        return left >= right
      case '=':
        return left === right
      case '<>':
        return left !== right
      default:
        throw new Error(`bad operator ${op}`)
    }
  }
  function and() {
    let v = atom()
    while (peek() === 'AND') {
      next()
      const r = atom()
      v = v && r
    }
    return v
  }
  function or() {
    let v = and()
    while (peek() === 'OR') {
      next()
      const r = and()
      v = v || r
    }
    return v
  }
  const result = or()
  if (i !== tokens.length) throw new Error('trailing tokens in condition')
  return result
}

function applyUpdate(expr, item, scope) {
  const tokens = tokenize(expr)
  let i = 0
  let mode = null
  while (i < tokens.length) {
    const t = tokens[i]
    if (t === 'SET' || t === 'ADD') {
      mode = t
      i++
      continue
    }
    if (t === ',') {
      i++
      continue
    }
    const attr = scope.name(tokens[i++])
    if (mode === 'ADD') {
      item[attr] = (item[attr] ?? 0) + scope.value(tokens[i++])
    } else if (mode === 'SET') {
      if (tokens[i++] !== '=') throw new Error('expected =')
      let value
      if (tokens[i].startsWith('#')) {
        value = (item[scope.name(tokens[i++])] ?? 0)
        if (tokens[i] === '+') {
          i++
          value += scope.value(tokens[i++])
        }
      } else {
        value = scope.value(tokens[i++])
      }
      item[attr] = value
    } else {
      throw new Error('update expression must start with SET or ADD')
    }
  }
}

function assertAllUsed(scope) {
  for (const n of Object.keys(scope.names)) {
    if (!scope.usedNames.has(n)) throw new Error(`unused name alias ${n}`)
  }
  for (const v of Object.keys(scope.values)) {
    if (!scope.usedValues.has(v)) throw new Error(`unused value alias ${v}`)
  }
}

function awsError(name, extra = {}) {
  const err = new Error(name)
  err.name = name
  return Object.assign(err, extra)
}

export function createFakeDdb() {
  const rows = new Map() // "pk|sk" -> plain object
  const calls = [] // { op, input } deep copies, for leak scans
  const failures = [] // { op, error }
  const stubs = [] // { op, output }

  function record(op, input) {
    calls.push({ op, input: JSON.parse(JSON.stringify(input)) })
  }

  function interceptor(op) {
    const i = failures.findIndex((f) => f.op === op)
    if (i >= 0) throw failures.splice(i, 1)[0].error
    const s = stubs.findIndex((f) => f.op === op)
    if (s >= 0) return { output: stubs.splice(s, 1)[0].output }
    return null
  }

  // Runs one write's condition. Returns true when it passes.
  function check(cond, key, scopeArgs) {
    const scope = makeScope(scopeArgs.names, scopeArgs.values)
    const ok = evalCondition(cond, rows.get(key), scope)
    return { ok, scope }
  }

  function writeUpdate(input) {
    const key = keyOf(input.Key)
    const scope = makeScope(input.ExpressionAttributeNames, input.ExpressionAttributeValues)
    const ok = evalCondition(input.ConditionExpression, rows.get(key), scope)
    if (!ok) throw awsError('ConditionalCheckFailedException')
    const item = rows.get(key) ?? { pk: fromAv(input.Key.pk), sk: fromAv(input.Key.sk) }
    applyUpdate(input.UpdateExpression, item, scope)
    rows.set(key, item)
    assertAllUsed(scope)
  }

  const api = {
    async getItem(input) {
      record('getItem', input)
      const hooked = interceptor('getItem')
      if (hooked) return hooked.output
      const item = rows.get(keyOf(input.Key))
      return item ? { Item: Object.fromEntries(Object.entries(item).map(([k, v]) => [k, toAv(v)])) } : {}
    },
    async putItem(input) {
      record('putItem', input)
      interceptor('putItem')
      const item = Object.fromEntries(Object.entries(input.Item).map(([k, v]) => [k, fromAv(v)]))
      const key = `${item.pk}|${item.sk}`
      if (input.ConditionExpression) {
        const { ok, scope } = check(input.ConditionExpression, key, {
          names: input.ExpressionAttributeNames,
          values: input.ExpressionAttributeValues,
        })
        if (!ok) throw awsError('ConditionalCheckFailedException')
        assertAllUsed(scope)
      }
      rows.set(key, item)
      return {}
    },
    async updateItem(input) {
      record('updateItem', input)
      interceptor('updateItem')
      writeUpdate(input)
      return {}
    },
    async deleteItem(input) {
      record('deleteItem', input)
      interceptor('deleteItem')
      const key = keyOf(input.Key)
      if (input.ConditionExpression) {
        const { ok, scope } = check(input.ConditionExpression, key, {
          names: input.ExpressionAttributeNames,
          values: input.ExpressionAttributeValues,
        })
        if (!ok) throw awsError('ConditionalCheckFailedException')
        assertAllUsed(scope)
      }
      rows.delete(key)
      return {}
    },
    async transactWriteItems(input) {
      record('transactWriteItems', input)
      interceptor('transactWriteItems')
      const reasons = input.TransactItems.map((t) => {
        const w = t.Put ?? t.Update ?? t.Delete
        const key = t.Put ? `${fromAv(w.Item.pk)}|${fromAv(w.Item.sk)}` : keyOf(w.Key)
        const { ok, scope } = check(w.ConditionExpression, key, {
          names: w.ExpressionAttributeNames,
          values: w.ExpressionAttributeValues,
        })
        if (t.Update) {
          // Validate the update expression and aliases against a scratch copy.
          const scratch = { ...(rows.get(key) ?? {}) }
          applyUpdate(w.UpdateExpression, scratch, scope)
        }
        assertAllUsed(scope)
        return { Code: ok ? 'None' : 'ConditionalCheckFailed' }
      })
      if (reasons.some((r) => r.Code !== 'None')) {
        throw awsError('TransactionCanceledException', { CancellationReasons: reasons })
      }
      for (const t of input.TransactItems) {
        if (t.Put) {
          const item = Object.fromEntries(Object.entries(t.Put.Item).map(([k, v]) => [k, fromAv(v)]))
          rows.set(`${item.pk}|${item.sk}`, item)
        } else if (t.Update) {
          const key = keyOf(t.Update.Key)
          const item = rows.get(key) ?? { pk: fromAv(t.Update.Key.pk), sk: fromAv(t.Update.Key.sk) }
          applyUpdate(t.Update.UpdateExpression, item, makeScope(t.Update.ExpressionAttributeNames, t.Update.ExpressionAttributeValues))
          rows.set(key, item)
        } else if (t.Delete) {
          rows.delete(keyOf(t.Delete.Key))
        }
      }
      return {}
    },
  }

  return {
    ...api,
    calls,
    // Next call of `op` throws `error`.
    failNext(op, error = awsError('InternalServerError')) {
      failures.push({ op, error })
    },
    // Next call of `op` returns `output` and does nothing else (used to simulate a stale read).
    stubNext(op, output) {
      stubs.push({ op, output })
    },
    get(pk, sk) {
      const item = rows.get(`${pk}|${sk}`)
      return item ? { ...item } : undefined
    },
    set(pk, sk, fields) {
      rows.set(`${pk}|${sk}`, { pk, sk, ...fields })
    },
    all() {
      return [...rows.values()].map((r) => ({ ...r }))
    },
    allCallsJson() {
      return JSON.stringify(calls)
    },
    awsError,
  }
}
