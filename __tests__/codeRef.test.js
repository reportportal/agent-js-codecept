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

  test('returns undefined when file is missing and there are no titles', () => {
    expect(getCodeRef(undefined, [])).toBeUndefined();
  });

  test('joins only the titles with "/" when file is missing', () => {
    withCodeceptDir('/project', () => {
      expect(getCodeRef(undefined, ['Login', 'user signs in'])).toBe('Login/user signs in');
    });
  });

  test('builds <relativePath>/<title>... when codecept_dir and file are set', () => {
    withCodeceptDir('/project', () => {
      const file = path.join('/project', 'tests', 'login_test.js');
      expect(getCodeRef(file, ['Login', 'login with valid user'])).toBe(
        'tests/login_test.js/Login/login with valid user',
      );
    });
  });

  test('uses "/" separators even on platforms where path.sep is "\\"', () => {
    const originalSep = path.sep;
    Object.defineProperty(path, 'sep', { value: '\\', configurable: true });
    try {
      withCodeceptDir('C:\\project', () => {
        // path.relative on POSIX treats the whole thing as one segment; the helper must
        // still return a POSIX-joined value regardless of host separator.
        const file = 'C:\\project\\tests\\login_test.js';
        const ref = getCodeRef(file, ['Login']);
        expect(ref).not.toContain('\\');
        expect(ref.endsWith('/Login')).toBe(true);
      });
    } finally {
      Object.defineProperty(path, 'sep', { value: originalSep, configurable: true });
    }
  });

  test('falls back to the raw file path when codecept_dir is unset', () => {
    withCodeceptDir(undefined, () => {
      const file = '/abs/path/tests/login_test.js';
      expect(getCodeRef(file, ['Login'])).toBe('/abs/path/tests/login_test.js/Login');
    });
  });

  test('does not throw when global.codecept_dir has never been defined', () => {
    // Simulate the "never defined" state by replacing the global with a plain object
    // that has no codecept_dir key at all. A bare `codecept_dir` reference would throw
    // ReferenceError; the helper must survive via a safe global read.
    withCodeceptDir(undefined, () => {
      expect(() => getCodeRef('/a/b/c_test.js', ['S'])).not.toThrow();
    });
  });

  test('ignores an empty or non-string codecept_dir', () => {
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

  test('is <relativePath>/<title> when file is set', () => {
    global.codecept_dir = '/project';
    const suite = { title: 'Login', file: path.join('/project', 'tests', 'login_test.js') };
    expect(suiteCodeRef(suite)).toBe('tests/login_test.js/Login');
  });

  test('is the bare title when the suite has no file', () => {
    expect(suiteCodeRef({ title: 'Suite', file: undefined })).toBe('Suite');
  });
});

describe('testCodeRef', () => {
  afterEach(() => {
    delete global.codecept_dir;
  });

  test('matches the AC example "tests/login_test.js/Login/login with valid user"', () => {
    global.codecept_dir = '/project';
    const parent = { title: 'Login', file: path.join('/project', 'tests', 'login_test.js') };
    const test = { title: 'login with valid user', parent };
    expect(testCodeRef(test)).toBe('tests/login_test.js/Login/login with valid user');
  });

  test('uses the parent suite file when the test itself has no file', () => {
    global.codecept_dir = '/project';
    const parent = { title: 'Login', file: path.join('/project', 'tests', 'login_test.js') };
    const test = { title: 'scenario', parent, file: undefined };
    expect(testCodeRef(test)).toBe('tests/login_test.js/Login/scenario');
  });

  test('falls back to <title> when no parent and no file are available', () => {
    expect(testCodeRef({ title: 'orphan', parent: undefined })).toBe('orphan');
  });
});
