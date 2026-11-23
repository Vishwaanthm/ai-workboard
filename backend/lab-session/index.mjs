// Lambda entry point. This is the only file that touches the real AWS SDK, and tests never import it
// for anything but its shape. The SDK v3 clients ship with the nodejs22.x runtime, so the zip has no
// node_modules. They are imported lazily on the first call, so cold start work stays small and a
// missing SDK can never break module loading.

import { randomBytes } from 'node:crypto'
import { readConfig } from './src/config.mjs'
import { createHandler } from './src/handler.mjs'

const REGION = 'ap-southeast-2'

let stsPromise
let ddbPromise

function stsClient() {
  stsPromise ??= import('@aws-sdk/client-sts').then(({ STSClient, AssumeRoleCommand }) => ({
    client: new STSClient({ region: REGION }),
    AssumeRoleCommand,
  }))
  return stsPromise
}

function ddbClient() {
  ddbPromise ??= import('@aws-sdk/client-dynamodb').then((mod) => ({
    client: new mod.DynamoDBClient({ region: REGION }),
    mod,
  }))
  return ddbPromise
}

export function defaultDeps(env = process.env) {
  const ddbCall = (CommandName) => async (input) => {
    const { client, mod } = await ddbClient()
    return client.send(new mod[CommandName](input))
  }
  return {
    sts: {
      assumeRole: async (input) => {
        const { client, AssumeRoleCommand } = await stsClient()
        return client.send(new AssumeRoleCommand(input))
      },
    },
    ddb: {
      getItem: ddbCall('GetItemCommand'),
      putItem: ddbCall('PutItemCommand'),
      updateItem: ddbCall('UpdateItemCommand'),
      deleteItem: ddbCall('DeleteItemCommand'),
      transactWriteItems: ddbCall('TransactWriteItemsCommand'),
    },
    fetch: (...args) => globalThis.fetch(...args),
    now: () => Date.now(),
    random: (n) => randomBytes(n),
    config: () => readConfig(env),
    // One record per request; the logger only ever passes whitelisted fields. It is logged as an OBJECT,
    // not a string: with the Lambda JSON log format an object argument is nested under `message`
    // (so the metric filters in infra/bedrock-labs.yaml read $.message.decision), while a string would
    // arrive as one opaque text value and match no JSON filter.
    log: (line) => console.log(JSON.parse(line)),
  }
}

export const handler = createHandler(defaultDeps())
