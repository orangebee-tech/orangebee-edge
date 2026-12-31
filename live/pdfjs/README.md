# PDF.js for offline text extraction

The two unchanged browser modules are from Mozilla PDF.js, `pdfjs-dist` 5.6.205, copied from the local build tools' installed package. Copyright Mozilla Foundation. See the [Apache 2.0 license](LICENSE) and the license notice in each module.

| File from pdfjs-dist/build | SHA-256 |
| --- | --- |
| pdf.min.mjs | 2221020ea508479dcc1221f36f2731656339230097c69ba1f78802832c0ad685 |
| pdf.worker.min.mjs | 51a2fd1ea47f1a9b0814e65e0c336c739c54957795ee774e8f93cb81e8028dd1 |

`node live/build.cjs` compresses these modules into the local build directory. The service embeds and serves both from the same origin. They load on demand when opening a PDF. Only text extraction is used. Installing a viewer or a remote script is unnecessary.

Keep the two modules at the same version. When updating, verify their license, update the digest assertions in the distribution test and retest text extraction, failure paths and worker shutdown.
