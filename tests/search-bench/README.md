# The test bench for search

How often does PM find the right passage? This asks PM's own search, with its real models, about 280
questions in each of four languages (English, German, Hindi and Chinese) and counts.

```sh
just search-bench                                 # everything; the first time takes hours
just search-bench --languages en --models english # four minutes, and small downloads
```

It runs by hand and never in CI: it sets up PM's document engine in `src-tauri/target/search-bench`,
downloads the search models there (the multilingual pair is 2.8 GB) and lets them answer on your processor.
What a model answered is remembered, so the next run takes seconds, unless the texts, the models or
the engine changed.

## Before and after a change to the search

```sh
just search-bench --save before
# change something
just search-bench --save after --against before   # "93 (+2)": two more of 100 than before
```

A pull request that changes what the search finds says what this printed.

## What is asked

Everything here is made up, or openly licensed and written by people for this. Nobody's own files belong
in this folder.

- `en.json`, `de.json`, `hi.json`, `zh.json`: six kinds of papers, twelve of each that are alike but for the
  name and the values. Eight of them are files of their own, four stand in two long folders. Half of all files
  are connected ones, whose text PM reads for the answer. The four languages say and ask the same.
- The articles of [XQuAD](https://github.com/google-deepmind/xquad) (CC BY-SA 4.0), which the command
  downloads. `--no-articles` leaves them out.

| Questions | What they try |
| --- | --- |
| same words, other words | one fact, asked as the paper says it and as somebody would say it |
| in a long file | the same, where the paper is a part of a long folder |
| two parts, two files | an answer needs two passages, of one file or of two |
| goes on | "And the deposit?", after another question |
| a code | a reference number and nothing else |
| two versions | the paper has a first version with other values, marked as replaced |
| only in the old version | what the newer version no longer says |
| articles | real questions about real articles |
| no answer | nothing in the files answers it |

To ask more, add to all four files: a test holds them to the same shape, and every question to an answer
that is in its file and nowhere else. `src-tauri/src/search_bench/questions.rs` makes the questions.

## How to read it

- **in the 6**: of 100 questions, for how many is every passage that is needed among those the answer gets.
- **in first 20**: the same, among the first 20 the reranker put in order.
- **place**: 1 when the passage is first, 0.5 when it is second, 0 when it isn't found, on average.
- **called a weak match** and **called a good match**: what the confidence gate makes of the best score. It
  should call a question nothing answers weak, and no other.
- Seconds and memory are this computer's. The seconds are measured with no remembered answers.

A single question more or less is 3 of 100 in most rows, and 0.4 in the last. Look at the last row first.
