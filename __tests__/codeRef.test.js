/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved
*/

const path = require('path');

const { getCodeRef, suiteCodeRef, testCodeRef } = require('../src/utils');

function withCodeceptDir(value, fn) {
  const previous = global.codecept_dir;
  if (value === undefined) delete global.codecept_dir;
  else global.codecept_dir = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete global.codecept_dir;
    else global.codecept_dir = previous;
  }
}

describe('getCodeRef', () => {
  afterEach(() => {
    delete global.codecept_dir;
  });

  test('returns undefined when file and titles are empty', () => {
    expect(getCodeRef(undefined, [])).toBeUndefined();
  });

  test('joins titles with "/" when file is missing', () => {
    withCodeceptDir('/project', () => {
      expect(getCodeRef(undefined, ['Login', 'user signs in'])).toBe('Login/user signs in');
    });
  });

  test('builds posix path relative to codecept_dir followed by titles', () => {
    withCodeceptDir('/project', () => {
      const file = path.join('/project', 'tests', 'login_test.js');
      expect(getCodeRef(file, ['Login', 'login with valid user'])).toBe(
        'tests/login_test.js/Login/login with valid user',
      );
    });
  });

  test('normalizes backslash path separators to "/"', () => {
    const originalSep = path.sep;
    Object.defineProperty(path, 'sep', { value: '\\', configurable: true });
    try {
      withCodeceptDir('C:\\project', () => {
        const ref = getCodeRef('C:\\project\\tests\\login_test.js', ['Login']);
        expect(ref).not.toContain('\\');
        expect(ref.endsWith('/Login')).toBe(true);
      });
    } finally {
      Object.defineProperty(path, 'sep', { value: originalSep, configurable: true });
    }
  });

  test('falls back to the raw file path when codecept_dir is unset or invalid', () => {
    withCodeceptDir(undefined, () => {
      expect(getCodeRef('/abs/path/tests/login_test.js', ['Login'])).toBe(
        '/abs/path/tests/login_test.js/Login',
      );
    });
    withCodeceptDir('', () => {
      expect(getCodeRef('/a/b/c.js', ['S'])).toBe('/a/b/c.js/S');
    });
    withCodeceptDir(42, () => {
      expect(getCodeRef('/a/b/c.js', ['S'])).toBe('/a/b/c.js/S');
    });
  });

  test('drops empty or non-string titles from the chain', () => {
    withCodeceptDir('/project', () => {
      const file = path.join('/project', 'login.js');
      expect(getCodeRef(file, ['Feature', '', null, undefined, 'Scenario'])).toBe(
        'login.js/Feature/Scenario',
      );
    });
  });
});

describe('suiteCodeRef', () => {
  afterEach(() => {
    delete global.codecept_dir;
  });

  test('joins relative file path and suite title', () => {
    global.codecept_dir = '/project';
    const suite = { title: 'Login', file: path.join('/project', 'tests', 'login_test.js') };
    expect(suiteCodeRef(suite)).toBe('tests/login_test.js/Login');
  });

  test('returns the suite title when file is missing', () => {
    expect(suiteCodeRef({ title: 'Suite', file: undefined })).toBe('Suite');
  });
});

describe('testCodeRef', () => {
  afterEach(() => {
    delete global.codecept_dir;
  });

  test('joins relative file path, suite title and test title', () => {
    global.codecept_dir = '/project';
    const parent = { title: 'Login', file: path.join('/project', 'tests', 'login_test.js') };
    const test = { title: 'login with valid user', parent };
    expect(testCodeRef(test)).toBe('tests/login_test.js/Login/login with valid user');
  });

  test('inherits the parent suite file when the test has no file', () => {
    global.codecept_dir = '/project';
    const parent = { title: 'Login', file: path.join('/project', 'tests', 'login_test.js') };
    const test = { title: 'scenario', parent, file: undefined };
    expect(testCodeRef(test)).toBe('tests/login_test.js/Login/scenario');
  });

  test('returns the test title when neither parent nor file is set', () => {
    expect(testCodeRef({ title: 'orphan', parent: undefined })).toBe('orphan');
  });
});
