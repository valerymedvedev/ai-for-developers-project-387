module.exports = {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "release-header": ({ header, raw }) => {
          const prefix = "COL-5: ";
          if (!header?.startsWith(prefix)) return [true];
          const repeat = header.slice(prefix.length);
          const [, separator, repeatedHeader] = raw.split(/\r?\n/, 3);
          return [
            separator === "" && repeatedHeader === repeat,
            "Repeat the Conventional Commit without COL-5: after a blank line for release-please",
          ];
        },
      },
    },
  ],
  rules: { "release-header": [2, "always"] },
  parserPreset: {
    parserOpts: {
      headerPattern: /^(?:COL-5: )?(\w+)(?:\(([^)]+)\))?!?: (.+)$/,
      headerCorrespondence: ["type", "scope", "subject"],
    },
  },
};
