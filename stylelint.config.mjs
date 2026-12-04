/** @type {import("stylelint").Config} */
export default {
  extends: ["stylelint-config-obsidianmd"],
  rules: {
    // Enforce hard plugin review & architecture guarantees
    "declaration-no-important": true,
    "color-named": "never",
    "property-disallowed-list": ["all"],
    "plugin/no-unsupported-browser-features": [
      true,
      {
        severity: "warning",
        browsers: ["electron >= 43"],
        ignore: ["css-nesting", "css-cascade-layers", "text-decoration", "multicolumn", "css-clip-path"],
      },
    ],
    "declaration-block-no-duplicate-properties": [
      true,
      {
        ignore: ["consecutive-duplicates-with-different-values"],
      },
    ],

    // Allow Obsidian and Waitforit naming conventions (e.g. .wf-companion-canvas--day, --wf-*)
    "selector-class-pattern": null,
    "custom-property-pattern": null,
    "keyframes-name-pattern": null,

    // Modern CSS color syntax and Sass output tolerances
    "at-rule-empty-line-before": null,
    "rule-empty-line-before": null,
    "comment-empty-line-before": null,
    "custom-property-empty-line-before": null,
    "declaration-empty-line-before": null,
    "selector-attribute-quotes": null,
    "color-function-notation": null,
    "color-function-alias-notation": null,
    "alpha-value-notation": null,
    "color-hex-length": null,
    "no-descending-specificity": null,
    "value-keyword-case": [
      "lower",
      {
        ignoreProperties: [
          "/^--wf-font-/",
          "/^--font-/",
          "font-family",
        ],
      },
    ],
  },
};
