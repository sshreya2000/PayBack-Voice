import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'backend/**/*', 'ai-agent/**/*']
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
