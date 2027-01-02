// The only file that talks to AWS. The SDK ships with the Lambda Node.js runtime.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ChangeMessageVisibilityCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sqs = new SQSClient({});
const { TABLE_NAME, QUEUE_URL } = process.env;
const expiresAt = (hours) => Math.floor(Date.now() / 1000) + hours * 3600;

const conditional = async (command) => {
  try {
    await db.send(command);
    return true;
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') return false;
    throw error;
  }
};

export const store = {
  async get(id) {
    const { Item } = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { pk: `event#${id}` }, ConsistentRead: true }));
    if (!Item) return undefined;
    const { pk, expiresAt: _, ...event } = Item;
    return event;
  },
  create: (event) => conditional(new PutCommand({
    TableName: TABLE_NAME,
    Item: { pk: `event#${event.id}`, ...event, expiresAt: expiresAt(24) },
    ConditionExpression: 'attribute_not_exists(pk)',
  })),
  // One counter item per key (the day, or a hashed visitor and hour), removed by TTL after `hours`
  takeQuota: (key, limit, hours) => conditional(new UpdateCommand({
    TableName: TABLE_NAME,
    Key: { pk: key },
    UpdateExpression: 'ADD used :one SET expiresAt = :ttl',
    ConditionExpression: 'attribute_not_exists(used) OR used < :limit',
    ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': expiresAt(hours) },
  })),
  // Conditional, so a redelivery handled twice at once cannot record an attempt twice or undo a delivery.
  update: (id, { status, attempts, entry }) => conditional(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { pk: `event#${id}` },
      UpdateExpression: 'SET #s = :s, attempts = :a, history = list_append(history, :e)',
      ConditionExpression: 'attempts < :a AND #s <> :done',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': status, ':a': attempts, ':e': [entry], ':done': 'delivered' },
  })),
};

export const queue = {
  send: (id) => sqs.send(new SendMessageCommand({ QueueUrl: QUEUE_URL, MessageBody: id })),
  delay: (ReceiptHandle, VisibilityTimeout) =>
    sqs.send(new ChangeMessageVisibilityCommand({ QueueUrl: QUEUE_URL, ReceiptHandle, VisibilityTimeout })),
};
