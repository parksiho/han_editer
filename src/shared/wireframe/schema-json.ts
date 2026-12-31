export const WIREFRAME_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['existing', 'changed'],
  properties: {
    existing: { $ref: '#/$defs/screen' },
    changed: { $ref: '#/$defs/screen' }
  },
  $defs: {
    screen: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'grid', 'cards'],
      properties: {
        title: { type: 'string' },
        sidebar: { type: 'object' },
        topBar: { type: 'object' },
        grid: {
          type: 'object',
          required: ['cols', 'rows'],
          properties: {
            cols: { type: 'integer' },
            rows: { type: 'integer' }
          }
        },
        cards: { type: 'array' }
      }
    }
  }
} as const
