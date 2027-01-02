import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import yaml from 'js-yaml';

const loadSchemaFile = (filename) => {
  const filePath = join(process.cwd(), 'schemas', `${filename}.yaml`);
  const content = yaml.load(readFileSync(filePath, 'utf8'));
  if (content.type) {
    return { [filename]: content };
  }
  return content;
};

const loadAllSchemas = (...filenames) => {
  return filenames.reduce((acc, filename) => {
    return { ...acc, ...loadSchemaFile(filename) };
  }, {});
};

/**
 * Extract @swagger JSDoc blocks from all .js files in a directory and
 * return the merged OpenAPI paths object. Replaces swagger-jsdoc without
 * pulling in glob or any other transitive dependency.
 */
const extractSwaggerPaths = (dir) => {
  const files = readdirSync(dir).filter(f => f.endsWith('.js'));
  const paths = {};

  for (const file of files) {
    const source = readFileSync(join(dir, file), 'utf8');
    const commentBlocks = source.match(/\/\*\*[\s\S]*?\*\//g) || [];

    for (const block of commentBlocks) {
      if (!block.includes('@swagger')) continue;

      const yamlContent = block
        .replace(/^\/\*\*/, '')
        .replace(/\*\/$/, '')
        .split('\n')
        .map(line => line.replace(/^\s*\*\s?/, ''))
        .filter(line => !line.trim().startsWith('@swagger'))
        .join('\n');

      const parsed = yaml.load(yamlContent);
      if (parsed && typeof parsed === 'object') {
        for (const [path, methods] of Object.entries(parsed)) {
          paths[path] = { ...paths[path], ...methods };
        }
      }
    }
  }
  return paths;
};

export function getServers() {
  return [
    {
      url: process.env.API_URL || 'http://localhost:8080',
      description: 'API Server',
    },
  ];
}

const definition = {
  openapi: '3.0.0',
  info: {
    title: 'SSHF API',
    version: '2.4.0',
    description: 'API for managing veterans documents with Google authentication',
  },
  servers: getServers(),
  components: {
    securitySchemes: {
      GoogleAuth: {
        type: 'oauth2',
        description:
          'Google OAuth2. The access token must be issued for this API\'s ' +
          'configured OAuth client; tokens from other clients are rejected ' +
          'with 401. Protected data endpoints return 401 for a missing, ' +
          'invalid, or wrong-audience token and 403 when the account email ' +
          'domain is not permitted or the user lacks the route permission ' +
          '(ALLOWED_EMAIL_DOMAINS is optional; AUTHZ_ROLE_FULL_GROUPS is required ' +
          'on Cloud Run and fails closed when empty). A 403 for a missing route ' +
          'permission includes requiredPermission. ' +
          'On Cloud Run an Admin SDK group-lookup failure returns 503 instead ' +
          'of an empty role list. Off Cloud Run that failure continues with ' +
          'no roles. GET /user/permissions is auth-only. ' +
          'Groups in AUTHZ_ROLE_*_GROUPS match direct or nested Workspace ' +
          'membership via members.hasMember. Each protected route declares ' +
          'x-required-permission.',
        flows: {
          implicit: {
            authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
            scopes: {
              'openid': 'OpenID Connect scope',
              'email': 'Email scope',
              'profile': 'Profile scope'
            }
          }
        },
        'x-clientId': process.env.GOOGLE_CLIENT_ID,
        'x-init': {
          clientId: process.env.GOOGLE_CLIENT_ID,
          appName: 'SSHF API'
        }
      },
      IntakeIdToken: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Google-signed service-account ID token used only by POST /review/applications ' +
          '(website intake via the hf_appcollector Cloud Function). The token audience must ' +
          'match REVIEW_INTAKE_AUDIENCE (defaults to API_URL) and the service-account email ' +
          'must be listed in REVIEW_INTAKE_SERVICE_ACCOUNTS. Returns 401 for a missing or ' +
          'invalid token and 403 for an unlisted account.'
      }
    },
    schemas: loadAllSchemas(
      'SearchRequest',
      'SearchResult',
      'SearchResults',
      'Error',
      'Veteran',
      'Guardian',
      'Flight',
      'FlightAssignment',
      'UnpairedVeteranResult',
      'UnpairedVeteranResults',
      'RecentActivityEntry',
      'RecentActivityList',
      'FlightDetailResult',
      'WaitlistVeteranGroup',
      'QueryRequest',
      'QueryResults',
      'ReviewApplication',
      'ReviewApplicationIntake',
      'ReviewApplicationSummary',
      'ReviewApplicationList',
      'ReviewApplicationCounts',
      'ReviewApplicationStatusUpdate',
      'ReviewApplicationAcceptResult',
      'PossibleMatch',
      'PossibleMatches',
      'DocRevision',
      'DocRevisionList',
      'DocDiffChange',
      'DocDiff',
      'GenericDocumentWrite',
      'UserPermissions',
      'FlightStatusBulkResult',
      'FutureStatusActivateRequest',
      'ReportCatalog',
      'ReportResult',
      'Dashboard',
      'SearchCatalog',
      'SearchInterpretRequest',
      'SearchInterpretResult',
      'StructuredSearchRequest',
      'StructuredSearchResults',
      'WaitlistResults',
      'HelpAskRequest',
      'HelpAskResult',
      'HelpDoc',
      'HelpDocList'
    )
  },
  security: [
    {
      GoogleAuth: ['openid', 'email', 'profile']
    }
  ]
};

export const specs = {
  ...definition,
  paths: extractSwaggerPaths(join(process.cwd(), 'routes'))
}; 