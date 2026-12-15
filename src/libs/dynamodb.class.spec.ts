import assert from 'node:assert/strict';
import {afterEach, describe, it, mock} from 'node:test';
import {
  BatchGetCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

import {DynamoDBBaseModel, hasConfiguredEndpoint, isOffline} from './dynamodb.class';
import {silenceConsole} from '../testing/test-helpers';

const TABLE_NAME = 'unit-test-table';
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type AnyCommand = {input: Record<string, unknown>};

/** Builds a model whose client answers each `send` call with the next queued response. */
function buildModel(responses: Record<string, unknown>[] = [{}]) {
  let callIndex = 0;
  const sendMock = mock.fn(async (_command: AnyCommand) => {
    const response = responses[Math.min(callIndex, responses.length - 1)];
    callIndex += 1;
    return response;
  });
  const model = new DynamoDBBaseModel({send: sendMock} as unknown as DynamoDBDocumentClient, TABLE_NAME);
  const sentCommand = (index: number): AnyCommand => sendMock.mock.calls[index].arguments[0];
  return {model, sendMock, sentCommand};
}

describe('DynamoDBBaseModel', () => {
  silenceConsole();

  describe('configuration', () => {
    const variableNames = ['IS_OFFLINE', 'AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_DYNAMODB'];
    const previousValues = variableNames.map((variableName) => process.env[variableName]);

    afterEach(() => {
      variableNames.forEach((variableName, index) => {
        if (previousValues[index] === undefined) delete process.env[variableName];
        else process.env[variableName] = previousValues[index];
      });
    });

    it('points at DynamoDB Local when IS_OFFLINE is true and no endpoint is configured', () => {
      process.env.IS_OFFLINE = 'true';
      delete process.env.AWS_ENDPOINT_URL;
      delete process.env.AWS_ENDPOINT_URL_DYNAMODB;

      assert.equal(hasConfiguredEndpoint(), false);

      assert.equal(isOffline(), true);
      assert.deepEqual(DynamoDBBaseModel.getConfigurations({region: 'eu-west-1'}), {
        credentials: {accessKeyId: 'DEFAULTACCESSKEY', secretAccessKey: 'DEFAULTSECRET'},
        region: 'localhost',
        endpoint: 'http://localhost:8000',
      });
    });

    for (const variableName of ['AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_DYNAMODB']) {
      it(`leaves the endpoint to the SDK when ${variableName} is set, even offline`, () => {
        process.env.IS_OFFLINE = 'true';
        delete process.env.AWS_ENDPOINT_URL;
        delete process.env.AWS_ENDPOINT_URL_DYNAMODB;
        process.env[variableName] = 'https://127.0.0.1:9297';

        assert.equal(hasConfiguredEndpoint(), true);
        assert.deepEqual(DynamoDBBaseModel.getConfigurations({region: 'eu-west-1'}), {region: 'eu-west-1'});
        assert.deepEqual(DynamoDBBaseModel.getConfigurations(), {});
      });
    }

    it('returns the given options, or an empty object, when not offline', () => {
      delete process.env.IS_OFFLINE;

      assert.equal(isOffline(), false);
      assert.deepEqual(DynamoDBBaseModel.getConfigurations({region: 'eu-west-1'}), {region: 'eu-west-1'});
      assert.deepEqual(DynamoDBBaseModel.getConfigurations(), {});
    });

    it('exposes the table name and the client it was built with', () => {
      const {model, sendMock} = buildModel();

      assert.equal(model.tableName, TABLE_NAME);
      assert.equal((model.getClient() as unknown as {send: unknown}).send, sendMock);
    });
  });

  describe('create', () => {
    it('puts the item with equal createdAt and updatedAt timestamps', async () => {
      const {model, sentCommand} = buildModel();

      await model.create({PK: 'ITEM#1', SK: 'META', name: 'Keyboard'}, {ConditionExpression: 'attribute_not_exists(PK)'});

      const command = sentCommand(0);
      assert.ok(command instanceof PutCommand);
      assert.equal(command.input.TableName, TABLE_NAME);
      assert.equal(command.input.ConditionExpression, 'attribute_not_exists(PK)');
      const item = command.input.Item as Record<string, string>;
      assert.equal(item.name, 'Keyboard');
      assert.match(item.createdAt, ISO_TIMESTAMP);
      assert.equal(item.updatedAt, item.createdAt);
    });
  });

  describe('read', () => {
    it('gets by key with no projection by default', async () => {
      const {model, sentCommand} = buildModel([{Item: {PK: 'ITEM#1'}}]);

      const result = await model.read({PK: 'ITEM#1', SK: 'META'});

      const command = sentCommand(0);
      assert.ok(command instanceof GetCommand);
      assert.deepEqual(command.input.Key, {PK: 'ITEM#1', SK: 'META'});
      assert.equal(command.input.ProjectionExpression, undefined);
      assert.deepEqual(result.Item, {PK: 'ITEM#1'});
    });

    it('turns a projection into placeholders so reserved words are safe', async () => {
      const {model, sentCommand} = buildModel();

      await model.read({PK: 'ITEM#1', SK: 'META'}, {ProjectionExpression: 'name, status', ConsistentRead: true});

      assert.equal(sentCommand(0).input.ProjectionExpression, '#attr0, #attr1');
      assert.deepEqual(sentCommand(0).input.ExpressionAttributeNames, {'#attr0': 'name', '#attr1': 'status'});
      assert.equal(sentCommand(0).input.ConsistentRead, true);
    });
  });

  describe('update', () => {
    it('separates the keys from the attributes and stamps updatedAt', async () => {
      const {model, sentCommand} = buildModel();

      await model.update({PK: 'ITEM#1', SK: 'META', name: 'Hub', price: 9}, {ConditionExpression: 'attribute_exists(PK)'});

      const command = sentCommand(0);
      assert.ok(command instanceof UpdateCommand);
      assert.deepEqual(command.input.Key, {PK: 'ITEM#1', SK: 'META'});
      assert.equal(command.input.UpdateExpression, 'set #attrName0 = :val0, #attrName1 = :val1, #attrName2 = :val2');
      assert.deepEqual(command.input.ExpressionAttributeNames, {
        '#attrName0': 'name',
        '#attrName1': 'price',
        '#attrName2': 'updatedAt',
      });
      const values = command.input.ExpressionAttributeValues as Record<string, unknown>;
      assert.equal(values[':val0'], 'Hub');
      assert.equal(values[':val1'], 9);
      assert.match(values[':val2'] as string, ISO_TIMESTAMP);
      assert.equal(command.input.ConditionExpression, 'attribute_exists(PK)');
    });
  });

  describe('delete', () => {
    it('soft-deletes by default: an update that sets deletedAt', async () => {
      const {model, sentCommand, sendMock} = buildModel();

      await model.delete({PK: 'ITEM#1', SK: 'META'});

      assert.equal(sendMock.mock.callCount(), 1);
      const command = sentCommand(0);
      assert.ok(command instanceof UpdateCommand);
      assert.deepEqual(command.input.Key, {PK: 'ITEM#1', SK: 'META'});
      assert.deepEqual(command.input.ExpressionAttributeNames, {'#attrName0': 'deletedAt', '#attrName1': 'updatedAt'});
    });

    it('removes the item when forced', async () => {
      const {model, sentCommand} = buildModel();

      await model.delete({PK: 'ITEM#1', SK: 'META'}, true);

      const command = sentCommand(0);
      assert.ok(command instanceof DeleteCommand);
      assert.deepEqual(command.input.Key, {PK: 'ITEM#1', SK: 'META'});
    });
  });

  describe('query', () => {
    const request = {
      KeyConditionExpression: '#pk = :pk',
      ExpressionAttributeNames: {'#pk': 'PK'},
      ExpressionAttributeValues: {':pk': 'ITEM#1'},
    };

    it('follows LastEvaluatedKey until every page is read', async () => {
      const {model, sentCommand, sendMock} = buildModel([
        {Items: [{id: 1}, {id: 2}], LastEvaluatedKey: {PK: 'ITEM#1', SK: '2'}, ConsumedCapacity: {CapacityUnits: 1}},
        {Items: [{id: 3}], ConsumedCapacity: {}},
      ]);

      const result = await model.query(request as never, {IndexName: 'GSI1', ProjectionExpression: 'id'} as never);

      assert.deepEqual(result, {Items: [{id: 1}, {id: 2}, {id: 3}]});
      assert.equal(sendMock.mock.callCount(), 2);
      assert.ok(sentCommand(0) instanceof QueryCommand);
      assert.equal(sentCommand(0).input.IndexName, 'GSI1');
      assert.equal(sentCommand(0).input.ExclusiveStartKey, undefined);
      assert.deepEqual(sentCommand(0).input.ExpressionAttributeNames, {'#pk': 'PK', '#attr0': 'id'});
      assert.deepEqual(sentCommand(1).input.ExclusiveStartKey, {PK: 'ITEM#1', SK: '2'});
    });

    it('stops as soon as the limit is reached and asks only for what is left', async () => {
      const {model, sentCommand, sendMock} = buildModel([
        {Items: [{id: 1}, {id: 2}], LastEvaluatedKey: {SK: '2'}},
        {Items: [{id: 3}], LastEvaluatedKey: {SK: '3'}},
        {Items: [{id: 4}]},
      ]);

      const result = await model.query(request as never, {Limit: 3} as never);

      assert.equal(result.Items.length, 3);
      assert.equal(sendMock.mock.callCount(), 2);
      assert.equal(sentCommand(0).input.Limit, 3);
      assert.equal(sentCommand(1).input.Limit, 1);
    });

    it('sends no ExpressionAttributeNames when the request has none (DynamoDB rejects an empty map)', async () => {
      const {model, sentCommand} = buildModel([{Items: [{id: 1}]}]);

      await model.query({KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: {':pk': 'ITEM#1'}} as never);

      assert.equal(sentCommand(0).input.ExpressionAttributeNames, undefined);
      assert.equal(sentCommand(0).input.KeyConditionExpression, 'PK = :pk');
    });

    it('returns an empty list when the table answers with no items', async () => {
      const {model} = buildModel([{}]);

      assert.deepEqual(await model.query(request as never), {Items: []});
    });
  });

  describe('batchGet', () => {
    it('splits the keys into requests of 100', async () => {
      const keys = Array.from({length: 250}, (_unused, index) => ({PK: `ITEM#${index}`, SK: 'META'}));
      const {model, sentCommand, sendMock} = buildModel([{Responses: {[TABLE_NAME]: [{found: true}]}}]);

      const result = await model.batchGet(keys, {ProjectionExpression: 'name'});

      assert.equal(sendMock.mock.callCount(), 3);
      assert.ok(sentCommand(0) instanceof BatchGetCommand);
      const requestedKeys = (index: number) =>
        (sentCommand(index).input.RequestItems as Record<string, {Keys: unknown[]; ProjectionExpression: string}>)[TABLE_NAME];
      assert.deepEqual(
        [0, 1, 2].map((index) => requestedKeys(index).Keys.length),
        [100, 100, 50],
      );
      assert.equal(requestedKeys(0).ProjectionExpression, '#attr0');
      assert.equal(result.Items.length, 3);
    });

    it('retries the keys DynamoDB leaves unprocessed', async () => {
      const {model, sentCommand, sendMock} = buildModel([
        {Responses: {[TABLE_NAME]: [{id: 1}]}, UnprocessedKeys: {[TABLE_NAME]: {Keys: [{PK: 'ITEM#2', SK: 'META'}]}}},
        {Responses: {[TABLE_NAME]: [{id: 2}]}},
      ]);

      const result = await model.batchGet([
        {PK: 'ITEM#1', SK: 'META'},
        {PK: 'ITEM#2', SK: 'META'},
      ]);

      assert.deepEqual(result, {Items: [{id: 1}, {id: 2}]});
      assert.equal(sendMock.mock.callCount(), 2);
      const retriedKeys = (sentCommand(1).input.RequestItems as Record<string, {Keys: unknown[]}>)[TABLE_NAME].Keys;
      assert.deepEqual(retriedKeys, [{PK: 'ITEM#2', SK: 'META'}]);
    });

    it('makes no request for an empty key list', async () => {
      const {model, sendMock} = buildModel();

      assert.deepEqual(await model.batchGet([]), {Items: []});
      assert.equal(sendMock.mock.callCount(), 0);
    });
  });

  describe('helpers', () => {
    const {model} = buildModel();

    it('processProjectionExpression returns nothing for an empty projection', () => {
      const empty = {ProjectionExpression: undefined, ExpressionAttributeNames: undefined};

      assert.deepEqual(model.processProjectionExpression(undefined), empty);
      assert.deepEqual(model.processProjectionExpression(''), empty);
    });

    it('extractKeysAndItem recognises PK and SK in any letter case', () => {
      assert.deepEqual(model.extractKeysAndItem({pk: 'A', Sk: 'B', name: 'C'}), {
        keys: {pk: 'A', Sk: 'B'},
        item: {name: 'C'},
      });
    });

    it('buildUpdateParams builds one placeholder pair per attribute', () => {
      assert.deepEqual(model.buildUpdateParams({status: 'active'}), {
        UpdateExpression: 'set #attrName0 = :val0',
        ExpressionAttributeValues: {':val0': 'active'},
        ExpressionAttributeNames: {'#attrName0': 'status'},
      });
    });
  });
});
