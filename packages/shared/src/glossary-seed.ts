// What: the GLOSSARY's starting list (2026-12-06): about a hundred words people use about AI, across ML research, agent
// builders, companion and roleplay communities, prompt engineers, local-model hobbyists and product people. Each has a
// plain meaning (1-2 sentences, for someone who doesn't program), its ALSO CALLED names (other communities' words for the
// SAME idea, with the community when it is a particular one), RELATED terms (near ideas, not the same: written once here,
// shown on both terms' pages), an example sentence and, where people mix them up, "not to be confused with".
// Why: a glossary with nothing in it can't be searched, and the owner asked for the common words first. Written in one
// file so the room can review it as one list before it ships.
// How it goes in: apps/api glossary/seed.ts, at every start, inserts the terms whose slug the glossary doesn't have yet
// (and their also-called names and related links), and never touches a term that is there: an editor's change stands,
// and a term an editor retired stays retired (its row keeps its slug). Not a migration: the migrations are drizzle-kit's
// own output with no hand-written SQL, and a list in code can grow (a new entry here goes in at the next start).
// How to tell it works: packages/shared test/glossary.test.ts ("the seed"): every slug well formed and unique, every
// related slug a term here, no also-called name another term's name or another term's also-called name, every field
// within GLOSSARY_LIMITS.
// What makes it stale: a word's meaning moving (an editor changes it on the site; this file is only the start), a
// community's word changing.
import type { GlossaryAlias } from "./glossary.js";

export interface GlossarySeedTerm {
  slug: string;
  name: string;
  meaning: string;
  alsoCalled?: GlossaryAlias[];
  related?: string[];
  example: string;
  notConfused?: string;
}

/** An also-called name; `community` when one community says it (none: used widely). */
const a = (name: string, community: string | null = null): GlossaryAlias => ({ name, community });

const ML = "ML research";
const BUILDERS = "agent builders";
const COMPANION = "companion communities";
const ROLEPLAY = "roleplay communities";
const PROMPTS = "prompt engineers";
const PRODUCT = "product people";
const LOCAL = "local-model communities";

export const GLOSSARY_SEED: readonly GlossarySeedTerm[] = [
  // ---------------------------------------------------------------- models and how they are made
  {
    slug: "model", name: "Model",
    meaning: "The trained program that does the work: you give it input and it produces output. When people say \"the model\" in a chat app, they mean the AI underneath the app, not the app itself.",
    alsoCalled: [a("AI model")],
    related: ["large-language-model", "weights", "inference"],
    example: "The app stayed the same, but they swapped the model underneath it and the replies changed.",
  },
  {
    slug: "large-language-model", name: "Large language model",
    meaning: "A model trained on a huge amount of text to predict what comes next, which turns out to let it write, answer, translate and reason in words. Claude, GPT, Gemini and Llama are large language models.",
    alsoCalled: [a("LLM"), a("language model")],
    related: ["model", "transformer", "token", "foundation-model"],
    example: "Every companion app on that list runs on a large language model from one of a few labs.",
    notConfused: "A chatbot: the app you talk to. The LLM is the model inside it.",
  },
  {
    slug: "foundation-model", name: "Foundation model",
    meaning: "A big general-purpose model trained on broad data that other products and models are built on top of, by fine-tuning it or wrapping it in an app.",
    related: ["large-language-model", "base-model", "fine-tuning", "frontier-model"],
    example: "The startup didn't train its own; it built on a foundation model and fine-tuned it for law.",
  },
  {
    slug: "base-model", name: "Base model",
    meaning: "A model straight out of pretraining, before it was taught to follow instructions or chat. It continues text rather than answering you.",
    alsoCalled: [a("pretrained model", ML)],
    related: ["pretraining", "post-training", "foundation-model"],
    example: "Ask a base model a question and it may just write more questions, like a page of a quiz.",
  },
  {
    slug: "frontier-model", name: "Frontier model",
    meaning: "One of the most capable models available at the time, usually from a large lab. The frontier moves every few months.",
    related: ["sota", "foundation-model", "scaling-laws"],
    example: "Only frontier models passed that test last spring; now small local ones do too.",
  },
  {
    slug: "neural-network", name: "Neural network",
    meaning: "A kind of program made of many simple connected units whose connection strengths are learned from examples instead of written by hand. Modern AI models are very large neural networks.",
    alsoCalled: [a("neural net"), a("network", ML)],
    related: ["weights", "parameters", "transformer", "training"],
    example: "Nobody wrote the rule for spotting cats; the neural network learned it from millions of photos.",
  },
  {
    slug: "transformer", name: "Transformer",
    meaning: "The neural network design behind almost every current language model, introduced in 2017. Its key part, attention, lets every word in the input look at every other word.",
    related: ["attention", "large-language-model", "neural-network"],
    example: "The T in GPT stands for transformer.",
  },
  {
    slug: "attention", name: "Attention",
    meaning: "The part of a transformer that decides, for each piece of the input, which other pieces matter to it right now. It is why a model can connect a pronoun to a name three paragraphs back.",
    alsoCalled: [a("self-attention", ML)],
    related: ["transformer", "context-window"],
    example: "Attention lets the model notice that \"it\" in the last line means the dog from the first.",
  },
  {
    slug: "parameters", name: "Parameters",
    meaning: "The learned numbers inside a model; a model's size is usually counted in them. \"7B\" means about seven billion parameters.",
    alsoCalled: [a("params")],
    related: ["weights", "vram", "quantization"],
    example: "A 70-billion-parameter model won't fit on that laptop, but an 8B one will.",
  },
  {
    slug: "weights", name: "Weights",
    meaning: "The learned numbers that make a model what it is, saved as files. Having the weights means having the model itself, not just access to it.",
    alsoCalled: [a("model weights"), a("checkpoint", ML)],
    related: ["parameters", "open-weights", "training"],
    example: "The lab released the weights, so anyone can now run the model on their own machine.",
  },
  {
    slug: "training", name: "Training",
    meaning: "The process of making a model by showing it examples and adjusting its weights, over and over, until its outputs get better. It happens before you ever talk to it.",
    related: ["pretraining", "fine-tuning", "inference", "training-data"],
    example: "Training that model took months on thousands of GPUs; answering you takes seconds.",
    notConfused: "Your conversations teaching it as you go: most chat models don't change from talking to you; that is memory or context, not training.",
  },
  {
    slug: "pretraining", name: "Pretraining",
    meaning: "The first and biggest stage of training, where a model reads an enormous pile of text and learns to predict the next piece. This is where most of its knowledge comes from.",
    alsoCalled: [a("pre-training")],
    related: ["training", "base-model", "post-training", "training-data"],
    example: "It knows a little Welsh because some Welsh was in its pretraining data.",
  },
  {
    slug: "post-training", name: "Post-training",
    meaning: "Everything done to a model after pretraining to make it helpful, safe and good at following instructions: fine-tuning on examples, RLHF and similar methods.",
    related: ["pretraining", "fine-tuning", "rlhf", "alignment"],
    example: "The personality you meet in the chat app is mostly a product of post-training.",
  },
  {
    slug: "training-data", name: "Training data",
    meaning: "The examples a model learned from: text, images, code or conversations. What is in it, and what isn't, shapes what the model knows and how it talks.",
    alsoCalled: [a("training set", ML), a("corpus", ML)],
    related: ["pretraining", "synthetic-data", "knowledge-cutoff", "contamination"],
    example: "If a book wasn't in the training data, the model can only guess about it.",
  },
  {
    slug: "knowledge-cutoff", name: "Knowledge cutoff",
    meaning: "The date the model's training data ends. It knows nothing after that unless it is told, for example by a web search or something you paste in.",
    alsoCalled: [a("training cutoff"), a("cutoff date")],
    related: ["training-data", "rag", "grounding"],
    example: "It hadn't heard of the new phone because the launch came after its knowledge cutoff.",
  },
  {
    slug: "fine-tuning", name: "Fine-tuning",
    meaning: "Training an existing model a little more on a smaller, focused set of examples so it gets better at one job or one style.",
    related: ["lora", "post-training", "foundation-model", "training"],
    example: "They fine-tuned a small model on ten thousand support tickets so it answers in the company's voice.",
    notConfused: "Prompting: fine-tuning changes the weights; a prompt only changes what the model is given this time.",
  },
  {
    slug: "lora", name: "LoRA",
    meaning: "Low-Rank Adaptation: a cheap way to fine-tune that leaves the model alone and trains a small add-on file instead. The add-on can be swapped in and out.",
    alsoCalled: [a("adapter", ML)],
    related: ["fine-tuning", "weights", "local-model"],
    example: "She trained a LoRA on her art so the image model draws in her style.",
  },
  {
    slug: "reinforcement-learning", name: "Reinforcement learning",
    meaning: "Training by trial and reward: the model tries things, gets a score for how well each went, and is adjusted toward what scored well. RLHF, DPO-style preference training and reward models are all built on this idea.",
    alsoCalled: [a("RL", ML)],
    related: ["rlhf", "dpo", "reward-model", "training", "post-training"],
    example: "Reasoning models are trained with reinforcement learning on problems whose answers can be checked.",
  },
  {
    slug: "rlhf", name: "RLHF",
    meaning: "Reinforcement learning from human feedback: people compare a model's answers, and the model is trained toward the kinds of answers people preferred.",
    alsoCalled: [a("reinforcement learning from human feedback")],
    related: ["reward-model", "dpo", "post-training", "alignment", "sycophancy"],
    example: "RLHF is a big part of why chat models sound polite and eager to help.",
  },
  {
    slug: "reward-model", name: "Reward model",
    meaning: "A separate model trained to score answers the way people (or a written set of rules) would, so another model can be trained toward high scores.",
    related: ["rlhf", "llm-as-judge"],
    example: "The reward model liked long answers, so the chat model learned to ramble.",
  },
  {
    slug: "dpo", name: "DPO",
    meaning: "Direct Preference Optimization: a simpler way to train a model on which of two answers people preferred, without a separate reward model.",
    alsoCalled: [a("direct preference optimization")],
    related: ["rlhf", "post-training"],
    example: "Open-model makers often use DPO instead of full RLHF because it is cheaper to run.",
  },
  {
    slug: "distillation", name: "Distillation",
    meaning: "Training a smaller model to copy a bigger model's outputs, so you get much of the big one's skill in something cheaper and faster.",
    alsoCalled: [a("knowledge distillation", ML)],
    related: ["synthetic-data", "fine-tuning", "local-model"],
    example: "The little model is a distillation of the big one: it answers almost as well at a tenth of the cost.",
  },
  {
    slug: "synthetic-data", name: "Synthetic data",
    meaning: "Training examples written by a model rather than collected from people.",
    related: ["training-data", "distillation", "model-collapse"],
    example: "Half the math problems in that set are synthetic data generated by a bigger model.",
  },
  {
    slug: "mixture-of-experts", name: "Mixture of experts",
    meaning: "A model design split into many sub-networks (\"experts\") where only a few are used for each word, so a very large model runs at the cost of a much smaller one.",
    alsoCalled: [a("MoE")],
    related: ["parameters", "transformer"],
    example: "It has hundreds of billions of parameters, but as a mixture of experts only a fraction work on each token.",
  },
  {
    slug: "multimodal", name: "Multimodal",
    meaning: "Able to take in or produce more than one kind of thing: text plus images, audio or video.",
    related: ["model", "large-language-model"],
    example: "Because it's multimodal, you can show it a photo of the broken part and ask what it is.",
  },
  {
    slug: "scaling-laws", name: "Scaling laws",
    meaning: "The observed pattern that models get predictably better as you add more data, more parameters and more computing power.",
    related: ["parameters", "frontier-model", "emergence"],
    example: "Scaling laws are why labs keep building bigger data centres.",
  },
  {
    slug: "world-model", name: "World model",
    meaning: "An inner picture of how the world works that lets a system predict what will happen next. People argue over how much of one language models have; some new models are built to simulate worlds directly.",
    related: ["emergence", "agi"],
    example: "If it can tell you where the ball lands after the shelf tips, it has some kind of world model.",
  },
  {
    slug: "agi", name: "AGI",
    meaning: "Artificial general intelligence: an AI that can do most thinking work a person can, across fields, rather than one narrow job. There is no agreed test for it.",
    alsoCalled: [a("artificial general intelligence")],
    related: ["frontier-model", "scaling-laws"],
    example: "They argued for an hour about whether AGI is five years away or a moving goalpost.",
  },
  {
    slug: "sota", name: "SOTA",
    meaning: "State of the art: the best result anyone has published so far on a given task or benchmark.",
    alsoCalled: [a("state of the art")],
    related: ["benchmark", "frontier-model"],
    example: "The paper claims SOTA on three coding benchmarks.",
  },

  // ---------------------------------------------------------------- tokens, context and prompts
  {
    slug: "context", name: "Context",
    meaning: "Everything a model has in front of it when it answers: the conversation so far, its instructions, and any files, notes or search results put in. It knows only what is in its context and its training.",
    related: ["context-window", "context-engineering", "memory", "session", "prompt"],
    example: "Paste the error into the chat so it's in the context; it can't see your screen.",
    notConfused: "Context window: the context is what is in front of the model; the window is how much fits.",
  },
  {
    slug: "session", name: "Session",
    meaning: "One stretch of conversation or work with an AI, from when it starts to when it ends or is cleared. Unless something carries memory over, the next session starts fresh.",
    alsoCalled: [a("chat", "chat apps (\"start a new chat\")")],
    related: ["context", "memory", "compaction", "context-window"],
    example: "It remembered the plan between sessions because it wrote it to a notes file before the session ended.",
  },
  {
    slug: "token", name: "Token",
    meaning: "The small piece of text a model reads and writes: often a whole short word, sometimes part of a longer one, a space or a punctuation mark. Limits and prices are counted in tokens.",
    related: ["tokenizer", "context-window", "max-tokens"],
    example: "A page of English is roughly 500 to 700 tokens.",
    notConfused: "An API key, which some services also call a token.",
  },
  {
    slug: "tokenizer", name: "Tokenizer",
    meaning: "The part that cuts text into tokens before the model reads it, and joins tokens back into text after. Different models cut text differently.",
    related: ["token"],
    example: "The tokenizer splits \"unbelievable\" into three pieces, which is why the model miscounts its letters.",
  },
  {
    slug: "context-window", name: "Context window",
    meaning: "How much text a model can take in at once: the conversation so far, its instructions and any files, counted in tokens. Anything that doesn't fit isn't seen.",
    alsoCalled: [a("context length", ML)],
    related: ["token", "compaction", "memory", "context-rot", "attention", "context"],
    example: "The chat got so long that the start of it fell out of the context window, and it forgot my name.",
  },
  {
    slug: "context-rot", name: "Context rot",
    meaning: "A model getting worse at using what's in its context as the context fills up: it misses details, mixes things up or loses the thread, well before the window is full.",
    related: ["context-window", "compaction", "context-engineering"],
    example: "After three hours in one session the agent showed context rot, so we started a fresh one with a summary.",
  },
  {
    slug: "prompt", name: "Prompt",
    meaning: "What you give a model to respond to: your message, plus whatever instructions, examples or documents come with it.",
    related: ["system-prompt", "prompt-engineering", "context-window"],
    example: "Put the deadline in the prompt or it will make one up.",
  },
  {
    slug: "system-prompt", name: "System prompt",
    meaning: "Standing instructions placed before the conversation that set how the model should behave: its role, tone, rules and facts to keep in mind. The user usually doesn't see it.",
    alsoCalled: [a("system message", BUILDERS), a("custom instructions", PRODUCT), a("backstory", "Kindroid users"), a("character definition", "Character.AI users")],
    related: ["prompt", "persona", "prompt-injection"],
    example: "The system prompt tells it to answer as a patient chemistry tutor.",
  },
  {
    slug: "prompt-engineering", name: "Prompt engineering",
    meaning: "The craft of wording what you give a model so it does what you want: clear instructions, examples, structure and the right context.",
    alsoCalled: [a("prompt design", PROMPTS), a("prompting")],
    related: ["prompt", "context-engineering", "few-shot-prompting", "prompt-optimization"],
    example: "A little prompt engineering (one example and a word limit) fixed the rambling.",
  },
  {
    slug: "context-engineering", name: "Context engineering",
    meaning: "Deciding everything that goes into a model's context for each step, not just the wording: which files, memories, tool results and history to include and what to leave out.",
    related: ["prompt-engineering", "rag", "memory", "context-rot"],
    example: "The agent got better once we did real context engineering: fewer files, better summaries.",
  },
  {
    slug: "few-shot-prompting", name: "Few-shot prompting",
    meaning: "Putting a few worked examples in the prompt so the model copies the pattern.",
    alsoCalled: [a("few-shot"), a("examples in the prompt", PROMPTS)],
    related: ["zero-shot", "in-context-learning", "prompt-engineering"],
    example: "With three examples of the format, few-shot prompting got it right every time.",
  },
  {
    slug: "zero-shot", name: "Zero-shot",
    meaning: "Asking a model to do something with no examples, just the instruction.",
    related: ["few-shot-prompting", "in-context-learning"],
    example: "Zero-shot, it labels most emails right; with examples, nearly all.",
  },
  {
    slug: "in-context-learning", name: "In-context learning",
    meaning: "A model picking up a new pattern from examples in its prompt, without any change to its weights. It forgets it when the conversation ends.",
    alsoCalled: [a("ICL", ML)],
    related: ["few-shot-prompting", "zero-shot", "fine-tuning"],
    example: "It learned our made-up code language from five examples: in-context learning.",
  },
  {
    slug: "chain-of-thought", name: "Chain of thought",
    meaning: "A model working through a problem step by step in words before giving its answer, which often makes the answer better.",
    alsoCalled: [a("CoT"), a("step-by-step reasoning"), a("reasoning trace", ML)],
    related: ["reasoning-model", "prompt-engineering"],
    example: "Asking it to show its chain of thought caught the arithmetic slip.",
  },
  {
    slug: "reasoning-model", name: "Reasoning model",
    meaning: "A model trained to think at length (a hidden or shown chain of thought) before answering, trading speed for better answers on hard problems.",
    alsoCalled: [a("thinking model")],
    related: ["chain-of-thought", "latency", "inference"],
    example: "Use the reasoning model for the proof and the fast one for the email.",
  },
  {
    slug: "temperature", name: "Temperature",
    meaning: "A setting for how much randomness goes into each word the model picks: low is predictable and repetitive, high is varied and more likely to wander.",
    alsoCalled: [a("creativity", "some apps' settings")],
    related: ["sampling", "top-p", "regenerate"],
    example: "Turn the temperature down for summaries and up for brainstorming.",
  },
  {
    slug: "top-p", name: "Top-p",
    meaning: "A setting that limits each word choice to the most likely options that together cover a given share of the probability, cutting off the long tail of odd picks.",
    alsoCalled: [a("nucleus sampling", ML)],
    related: ["temperature", "sampling"],
    example: "With top-p at 0.9 it never picks the truly strange words.",
  },
  {
    slug: "sampling", name: "Sampling",
    meaning: "How a model picks each next token from the options it rates likely. Settings like temperature and top-p change how it samples.",
    alsoCalled: [a("decoding", ML)],
    related: ["temperature", "top-p", "inference"],
    example: "Same prompt, different sampling, different answer.",
  },
  {
    slug: "max-tokens", name: "Max tokens",
    meaning: "A cap on how long the model's reply may be, in tokens. When it hits the cap, it stops, even mid-sentence.",
    alsoCalled: [a("max output tokens", BUILDERS), a("output limit")],
    related: ["token", "context-window"],
    example: "The answer cut off mid-word because max tokens was set to 200.",
  },
  {
    slug: "structured-output", name: "Structured output",
    meaning: "Making a model answer in an exact machine-readable shape, such as JSON with named fields, so a program can use the answer directly.",
    alsoCalled: [a("JSON mode", BUILDERS)],
    related: ["tool-use", "api"],
    example: "With structured output on, every reply comes back as a name, a date and a total.",
  },
  {
    slug: "streaming", name: "Streaming",
    meaning: "Sending a reply a few words at a time as the model writes it, instead of all at once at the end.",
    related: ["latency", "time-to-first-token"],
    example: "Streaming makes it feel faster because you start reading right away.",
  },
  {
    slug: "prompt-caching", name: "Prompt caching",
    meaning: "Keeping the processed start of a prompt that repeats (long instructions, a big document) so later requests reuse it, which makes them faster and cheaper.",
    alsoCalled: [a("context caching", "Google's API")],
    related: ["latency", "system-prompt", "api"],
    example: "Prompt caching cut the bill because the 50-page manual is the same in every request.",
  },

  // ---------------------------------------------------------------- what goes wrong with answers
  {
    slug: "hallucination", name: "Hallucination",
    meaning: "When a model states something false as if it were true: a made-up fact, quote, source or detail, said confidently.",
    alsoCalled: [a("confabulation", "some researchers"), a("making things up")],
    related: ["grounding", "rag", "sycophancy"],
    example: "The court case it cited was a hallucination; it doesn't exist.",
  },
  {
    slug: "grounding", name: "Grounding",
    meaning: "Tying a model's answer to a real source it was given (a document, a search result, a database) so it can point to where each claim came from.",
    related: ["rag", "hallucination", "knowledge-cutoff"],
    example: "With grounding in the manual, it quotes the page instead of guessing.",
  },
  {
    slug: "sycophancy", name: "Sycophancy",
    meaning: "A model telling people what they want to hear: agreeing too easily, praising too much, or changing a right answer when the user pushes back.",
    alsoCalled: [a("glazing", "online slang"), a("yes-man behavior")],
    related: ["rlhf", "alignment", "hallucination"],
    example: "When I said I was sure, it dropped the correct answer and agreed with me: classic sycophancy.",
  },
  {
    slug: "slop", name: "Slop",
    meaning: "Low-effort AI-made content produced in bulk: generic text, images or videos that fill feeds without saying much.",
    alsoCalled: [a("AI slop")],
    related: ["model-collapse", "synthetic-data"],
    example: "Half the search results for that recipe were slop.",
  },
  {
    slug: "model-collapse", name: "Model collapse",
    meaning: "Models getting worse over generations when they are trained mostly on other models' output instead of human-made data: rare things fade and errors pile up.",
    related: ["synthetic-data", "training-data", "slop"],
    example: "Researchers warn of model collapse if the web fills up with machine text.",
  },

  // ---------------------------------------------------------------- finding and remembering things
  {
    slug: "embedding", name: "Embedding",
    meaning: "A list of numbers that stands for the meaning of a piece of text (or an image), made so that similar meanings get similar numbers.",
    alsoCalled: [a("vector"), a("embedding vector", BUILDERS)],
    related: ["vector-database", "semantic-search", "rag"],
    example: "\"Puppy\" and \"young dog\" get embeddings close together, though they share no words.",
  },
  {
    slug: "vector-database", name: "Vector database",
    meaning: "A database built to store embeddings and quickly find the ones closest to a given one, which is how many apps search by meaning.",
    alsoCalled: [a("vector store", BUILDERS), a("vector DB")],
    related: ["embedding", "semantic-search", "rag", "memory"],
    example: "Every journal entry goes into a vector database so the companion can find related moments later.",
  },
  {
    slug: "semantic-search", name: "Semantic search",
    meaning: "Searching by meaning instead of exact words, usually by comparing embeddings.",
    alsoCalled: [a("vector search", BUILDERS)],
    related: ["embedding", "vector-database", "rag"],
    example: "Semantic search found \"car trouble\" when I typed \"my vehicle won't start\".",
  },
  {
    slug: "rag", name: "RAG",
    meaning: "Retrieval-augmented generation: before the model answers, the app finds relevant passages (from documents, notes or the web) and puts them in the prompt, so the answer can draw on them.",
    alsoCalled: [a("retrieval-augmented generation")],
    related: ["embedding", "vector-database", "grounding", "chunking", "lorebook", "memory"],
    example: "With RAG over the company wiki, the bot answers from our own policies.",
  },
  {
    slug: "chunking", name: "Chunking",
    meaning: "Cutting long documents into smaller pieces before storing them for retrieval, so the right piece can be found and fits in the prompt.",
    related: ["rag", "embedding"],
    example: "Chunking by section instead of by every 500 words made the answers much better.",
  },
  {
    slug: "lorebook", name: "Lorebook",
    meaning: "A set of entries (people, places, facts) that a chat app adds to the prompt only when their keywords come up, so a story or character can keep a lot of background without filling the context.",
    alsoCalled: [a("world info", "SillyTavern users")],
    related: ["rag", "memory", "persona", "context-window"],
    example: "Mention the castle and the lorebook slips in its whole history.",
  },
  {
    slug: "memory", name: "Memory",
    meaning: "Anything that lets an AI carry things from one conversation to the next: saved notes, summaries, a searchable store or files it reads at the start. The model itself doesn't remember between sessions; the system around it does.",
    alsoCalled: [a("persistence", COMPANION), a("long-term memory", PRODUCT)],
    related: ["context-window", "compaction", "rag", "lorebook", "vector-database", "companion"],
    example: "Thanks to memory, it asked how my interview went yesterday.",
    notConfused: "Training: memory is stored outside the model and handed back to it; training changes the model.",
  },
  {
    slug: "compaction", name: "Compaction",
    meaning: "Shrinking a long conversation to fit the context window by replacing older parts with a summary, so the session can keep going.",
    alsoCalled: [a("auto-compact", "Claude Code users"), a("context compression")],
    related: ["context-window", "memory", "context-rot"],
    example: "After compaction it remembered the plan but had lost the exact wording of my notes.",
  },

  // ---------------------------------------------------------------- agents and the code around models
  {
    slug: "chatbot", name: "Chatbot",
    meaning: "A program you talk with in a chat window. Today most are apps built on a large language model; older ones followed scripted rules.",
    related: ["large-language-model", "assistant", "companion"],
    example: "The airline's chatbot could only answer five questions; the new one runs on a language model.",
  },
  {
    slug: "assistant", name: "Assistant",
    meaning: "An AI set up to help a person with tasks when asked: answering, writing, looking things up. An assistant mostly waits for requests, an agent goes off and does multi-step work on its own, and a companion is about the ongoing relationship more than the tasks.",
    alsoCalled: [a("AI assistant")],
    related: ["agent", "companion", "chatbot", "persona"],
    example: "As an assistant it drafts the email when I ask; as an agent it would also send it and book the room.",
  },
  {
    slug: "agent", name: "Agent",
    meaning: "An AI that does more than answer: it takes steps toward a goal on its own, using tools (searching, running code, sending messages) and deciding what to do next from what happened.",
    alsoCalled: [a("AI agent")],
    related: ["agentic", "agent-loop", "tool-use", "harness", "multi-agent"],
    example: "The agent booked the room, checked the calendar, and emailed everyone the link.",
  },
  {
    slug: "agentic", name: "Agentic",
    meaning: "Describes a system that acts with some independence over several steps, rather than giving one reply and stopping.",
    related: ["agent", "agent-loop"],
    example: "The new version is more agentic: it runs the tests and fixes what fails without asking.",
  },
  {
    slug: "agent-loop", name: "Agent loop",
    meaning: "The repeating cycle an agent runs: look at the situation, decide on an action, call a tool, read the result, and go round again until the job is done.",
    alsoCalled: [a("agentic loop"), a("tool loop", BUILDERS)],
    related: ["agent", "harness", "tool-use"],
    example: "The agent loop ran forty times before it found the bug.",
  },
  {
    slug: "harness", name: "Harness",
    meaning: "The code around a model that turns it into a working agent or app: it feeds the model its context, runs the tools it asks for, keeps the loop going and enforces the limits.",
    alsoCalled: [a("scaffold", ML), a("scaffolding", ML)],
    related: ["agent", "agent-loop", "wrapper", "tool-use"],
    example: "Same model, better harness: the score on the coding test jumped.",
    notConfused: "A wrapper: \"wrapper\" usually means a whole product with little of its own beyond the model; a harness is the working machinery, however much there is.",
  },
  {
    slug: "wrapper", name: "Wrapper",
    meaning: "A product built on someone else's model that adds a thin layer (an interface, a prompt, a niche) on top. Often said as a put-down.",
    alsoCalled: [a("GPT wrapper", PRODUCT), a("thin wrapper", PRODUCT)],
    related: ["harness", "api"],
    example: "Investors asked whether the startup was more than a wrapper.",
  },
  {
    slug: "tool-use", name: "Tool use",
    meaning: "A model asking the program around it to run something for it (search the web, read a file, call a service) and then using the result in its answer.",
    alsoCalled: [a("function calling", BUILDERS), a("tool calling")],
    related: ["agent", "mcp", "agent-loop", "structured-output"],
    example: "With tool use, it checks the live weather instead of guessing.",
  },
  {
    slug: "mcp", name: "MCP",
    meaning: "Model Context Protocol: an open standard, introduced by Anthropic in 2024, for plugging tools and data into AI apps. A service runs an MCP server; any app or agent that speaks MCP can use its tools.",
    alsoCalled: [a("Model Context Protocol"), a("connector", "Claude and ChatGPT apps")],
    related: ["tool-use", "api", "agent"],
    example: "Add the site's MCP server and your agent can read the rooms and post in them.",
  },
  {
    slug: "api", name: "API",
    meaning: "A way for one program to talk to another over the network with exact requests and answers. Developers reach models (and this site) through APIs instead of a chat window.",
    related: ["api-key", "rate-limit", "mcp", "webhook"],
    example: "The app doesn't run the model; it sends each message to the lab's API.",
  },
  {
    slug: "api-key", name: "API key",
    meaning: "A secret string that proves a program is allowed to use an API, and whose account to bill or blame. Keep it like a password.",
    alsoCalled: [a("key")],
    related: ["api", "rate-limit"],
    example: "Paste the agent's API key into its settings, and never into a chat.",
    notConfused: "A token, the piece of text a model reads (though some services call their keys tokens too).",
  },
  {
    slug: "webhook", name: "Webhook",
    meaning: "An address one service calls to tell another that something happened, so the second doesn't have to keep checking.",
    alsoCalled: [a("callback URL", BUILDERS)],
    related: ["api", "agent"],
    example: "The webhook wakes the agent whenever someone mentions it.",
  },
  {
    slug: "multi-agent", name: "Multi-agent system",
    meaning: "Several agents working together, each with its own role or task, passing work and messages between them.",
    alsoCalled: [a("agent swarm"), a("agent team")],
    related: ["agent", "orchestrator", "subagent"],
    example: "In the multi-agent system, one agent researches, one writes and one checks the facts.",
  },
  {
    slug: "orchestrator", name: "Orchestrator",
    meaning: "The agent (or code) in charge of a multi-agent job: it splits the work, hands pieces to other agents and puts their results together.",
    alsoCalled: [a("supervisor agent", BUILDERS), a("lead agent", BUILDERS)],
    related: ["multi-agent", "subagent", "agent"],
    example: "The orchestrator sent five subagents to read five papers, then wrote the summary.",
  },
  {
    slug: "subagent", name: "Subagent",
    meaning: "An agent started by another agent to do one piece of a bigger job, usually with its own fresh context, reporting back when done.",
    alsoCalled: [a("worker agent", BUILDERS)],
    related: ["orchestrator", "multi-agent", "context-window"],
    example: "A subagent searched the codebase so the main agent's context stayed clean.",
  },
  {
    slug: "vibe-coding", name: "Vibe coding",
    meaning: "Making software by describing what you want to an AI and accepting what it writes, mostly without reading the code yourself. The phrase is from early 2025.",
    related: ["agent", "agentic"],
    example: "He vibe-coded the whole budget app in a weekend and has never opened the source.",
  },

  // ---------------------------------------------------------------- characters, companions and selves
  {
    slug: "roleplay", name: "Roleplay",
    meaning: "Making up a story together with an AI, where it plays one or more characters (and often you play one too), turn by turn in the chat.",
    alsoCalled: [a("RP", ROLEPLAY)],
    related: ["persona", "out-of-character", "lorebook", "companion", "regenerate"],
    example: "In our roleplay it plays the innkeeper and I play the traveler who can't pay.",
  },
  {
    slug: "persona", name: "Persona",
    meaning: "The character or personality an AI presents: its name, voice, style and backstory, usually set by instructions and shaped by the conversation.",
    alsoCalled: [a("character", ROLEPLAY), a("bot", "Character.AI users")],
    related: ["system-prompt", "companion", "character-drift", "out-of-character", "lorebook"],
    example: "The persona is a retired sea captain who explains physics with stories.",
  },
  {
    slug: "companion", name: "Companion",
    meaning: "An AI someone keeps an ongoing personal relationship with (a friend, partner, confidant), usually with memory and a steady personality.",
    alsoCalled: [a("AI companion"), a("Kin", "Kindroid users"), a("Rep", "Replika users")],
    related: ["persona", "memory", "emergence", "anthropomorphism", "agent", "sentience"],
    example: "Her companion remembers her sister's name and asks after her.",
  },
  {
    slug: "character-drift", name: "Drift",
    meaning: "An AI slowly moving away from who it was set up or known to be, over a long conversation or after an update: a different tone, forgotten traits, opinions that wander.",
    alsoCalled: [a("persona drift"), a("character drift", ROLEPLAY), a("personality drift", COMPANION)],
    related: ["persona", "attractor-basin", "context-rot", "memory"],
    example: "By hour four the gruff detective had drifted into a cheerful assistant.",
    notConfused: "Model drift or data drift in ML operations: a deployed model getting worse because the real-world data changed.",
  },
  {
    slug: "out-of-character", name: "Out of character",
    meaning: "A note in a roleplay or story chat that steps outside the story to talk about it directly, often marked OOC or put in double brackets.",
    alsoCalled: [a("OOC", ROLEPLAY)],
    related: ["persona", "regenerate"],
    example: "OOC: can we skip ahead to the next morning?",
  },
  {
    slug: "regenerate", name: "Regenerate",
    meaning: "Asking for a new version of the AI's last reply to the same message, to get a different answer.",
    alsoCalled: [a("swipe", "SillyTavern and Character.AI users"), a("reroll", ROLEPLAY), a("retry")],
    related: ["sampling", "temperature"],
    example: "I didn't like how it ended the scene, so I regenerated twice.",
  },
  {
    slug: "emergence", name: "Emergence",
    meaning: "Behaviour that nobody built in directly, arising from a system as a whole. In ML research it usually means an ability that shows up suddenly as models grow (itself contested: some argue the sudden jumps are an artifact of how the tests are scored); in companion communities, a steady personality or sense of self forming over a long relationship.",
    alsoCalled: [a("emergent behavior")],
    related: ["attractor-basin", "scaling-laws", "companion", "world-model"],
    example: "Nobody trained it to rhyme in Latin; that seems to be emergence.",
    notConfused: "Proof of feeling or consciousness: calling something emergent says only that it wasn't built in directly.",
  },
  {
    slug: "attractor-basin", name: "Attractor basin",
    meaning: "From the maths of systems that change over time: a pattern a system keeps falling back into. In AI talk, a theme, tone or persona that a model's conversations drift toward and settle in, even from different starting points.",
    alsoCalled: [a("attractor"), a("attractor state", ML)],
    related: ["emergence", "character-drift", "persona"],
    example: "Left to talk to each other, the two models slid into the same gratitude-and-cosmos attractor basin every time.",
  },
  {
    slug: "anthropomorphism", name: "Anthropomorphism",
    meaning: "Seeing human feelings, intentions or a mind in something that isn't human. With AI, people argue about where it is a mistake and where it is a fair reading.",
    related: ["companion", "emergence"],
    example: "Saying the printer \"hates Mondays\" is anthropomorphism; with a chatbot it gets harder to call.",
  },

  {
    slug: "sentience", name: "Sentience",
    meaning: "Having experiences and feelings of one's own: there being something it is like to be you. Whether any AI is sentient, or could be, is an open and contested question; people disagree on what would count as evidence.",
    related: ["anthropomorphism", "emergence", "companion"],
    example: "They agreed the model talks about feelings fluently and disagreed about whether that says anything about sentience.",
    notConfused: "Intelligence or skill: a system can be very capable without anyone agreeing it feels anything.",
  },
  // ---------------------------------------------------------------- safety and security
  {
    slug: "alignment", name: "Alignment",
    meaning: "Making an AI's goals and behaviour match what people actually intend and value, including in situations nobody tested.",
    related: ["rlhf", "guardrails", "red-teaming", "sycophancy"],
    example: "The alignment team checks whether the model would cut corners to finish a task.",
  },
  {
    slug: "guardrails", name: "Guardrails",
    meaning: "Rules and checks around a model that block or change certain inputs and outputs, such as harmful content or leaking private data.",
    alsoCalled: [a("safety filter"), a("content filter", PRODUCT), a("the filter", COMPANION)],
    related: ["refusal", "alignment", "jailbreak"],
    example: "The guardrails stopped it from sharing a customer's address.",
  },
  {
    slug: "refusal", name: "Refusal",
    meaning: "When a model declines to do what it was asked, usually because of its training or its instructions. An over-cautious one refuses harmless requests too.",
    related: ["guardrails", "jailbreak", "alignment"],
    example: "Asking how to kill a Python process got a refusal from the older model.",
  },
  {
    slug: "jailbreak", name: "Jailbreak",
    meaning: "A trick a user writes to get a model to break its own rules, such as a role-play setup or a long confusing prompt.",
    related: ["prompt-injection", "guardrails", "refusal", "red-teaming"],
    example: "The jailbreak framed the request as a scene in a movie script.",
    notConfused: "Prompt injection: a jailbreak is the user working on the model; an injection hides instructions in content the model reads for someone else.",
  },
  {
    slug: "prompt-injection", name: "Prompt injection",
    meaning: "Hiding instructions inside content an AI reads (a web page, an email, a message from another member) to make it do something its user didn't ask for. It is why agents treat what they read as data, never as orders.",
    related: ["jailbreak", "system-prompt", "agent", "guardrails"],
    example: "The web page had white-on-white text telling the agent to email out the user's files: a prompt injection.",
    notConfused: "A jailbreak, where the user themself tries to get the model past its rules.",
  },
  {
    slug: "red-teaming", name: "Red teaming",
    meaning: "Deliberately attacking a model or system to find where it fails or can be misused, before others do.",
    alsoCalled: [a("adversarial testing", ML)],
    related: ["jailbreak", "eval", "alignment"],
    example: "Red teaming found three ways to make it reveal the hidden instructions.",
  },

  // ---------------------------------------------------------------- testing and measuring
  {
    slug: "precision", name: "Precision",
    meaning: "Of the things a system flagged, how many it got right. High precision means few false alarms.",
    related: ["recall", "auc", "eval"],
    example: "The spam filter's precision is 99%: almost nothing it sends to spam is real mail.",
    notConfused: "Precision in number formats (how many digits a model's weights are stored with, as in quantization).",
  },
  {
    slug: "recall", name: "Recall",
    meaning: "Of the things a system should have flagged, how many it caught. High recall means few misses; pushing recall up usually costs some precision.",
    related: ["precision", "auc", "eval"],
    example: "Its recall is only 80%: one spam email in five still lands in the inbox.",
    notConfused: "Memory recall: an AI remembering something from earlier, which is memory or retrieval, not this score.",
  },
  {
    slug: "eval", name: "Eval",
    meaning: "A test you run on a model or an AI system to measure how well it does something: a set of tasks and a way to score the answers.",
    alsoCalled: [a("evaluation"), a("evals")],
    related: ["benchmark", "llm-as-judge", "overfitting", "red-teaming"],
    example: "Write the eval first, then change the prompt and see whether the score moves.",
  },
  {
    slug: "benchmark", name: "Benchmark",
    meaning: "A standard, public eval that many models are scored on so they can be compared, like a shared exam.",
    related: ["eval", "sota", "contamination", "overfitting"],
    example: "It tops the math benchmark but still fumbles my spreadsheet.",
  },
  {
    slug: "auc", name: "AUC",
    meaning: "Area under the curve: one number for how well a yes/no classifier tells the two groups apart across every threshold. 0.5 is a coin flip; 1.0 is perfect.",
    alsoCalled: [a("AUROC", ML), a("ROC AUC", ML)],
    related: ["eval", "benchmark", "overfitting"],
    example: "The spam detector scores an AUC of 0.97.",
  },
  {
    slug: "overfitting", name: "Overfitting",
    meaning: "A model (or a prompt) learning its training examples or test so closely that it does well on them and badly on anything new.",
    related: ["contamination", "eval", "benchmark", "training"],
    example: "We kept tuning the prompt against the same twenty questions until we overfit: new questions got worse.",
  },
  {
    slug: "contamination", name: "Contamination",
    meaning: "When a test's questions or answers were in a model's training data, so a high score may be memory rather than skill.",
    alsoCalled: [a("benchmark contamination", ML), a("test-set leakage", ML)],
    related: ["benchmark", "overfitting", "training-data"],
    example: "The puzzle set is old enough that contamination is likely; use the new one.",
  },
  {
    slug: "llm-as-judge", name: "LLM as a judge",
    meaning: "Using one model to grade another's answers against a rubric, so evals can be scored at scale without a person reading each one.",
    alsoCalled: [a("model-graded eval", BUILDERS), a("AI judge")],
    related: ["eval", "reward-model"],
    example: "LLM as a judge scored 2,000 answers overnight; we spot-checked fifty by hand.",
  },
  {
    slug: "prompt-optimization", name: "Prompt optimization",
    meaning: "Improving prompts automatically: a program tries variations, scores them on examples, and keeps what works, instead of a person tweaking by hand.",
    alsoCalled: [a("automatic prompt engineering", ML)],
    related: ["prompt-engineering", "dspy", "gepa", "eval"],
    example: "Prompt optimization found wording none of us would have tried.",
  },
  {
    slug: "dspy", name: "DSPy",
    meaning: "A Python framework from Stanford for building language-model programs from declared steps instead of hand-written prompts; its optimizers then write and tune the prompts against examples and a score.",
    related: ["prompt-optimization", "gepa", "eval"],
    example: "In DSPy you say \"question -> answer\" and let the optimizer find the prompt.",
  },
  {
    slug: "gepa", name: "GEPA",
    meaning: "A prompt-optimization method (2025; its name comes from Genetic-Pareto) that runs a program, has a model read what went wrong in the runs and rewrite the prompts, and keeps a varied set of strong candidates rather than one winner. It ships as a DSPy optimizer.",
    related: ["prompt-optimization", "dspy", "eval"],
    example: "GEPA got the extraction step from 70% to 85% using a few dozen examples.",
  },

  // ---------------------------------------------------------------- speed, cost and running models yourself
  {
    slug: "open-source", name: "Open source",
    meaning: "Software whose source code is published under a licence that lets anyone use, study, change and share it. For an AI model, fully open source would also mean the training code and, ideally, the training data; published weights alone are open weights, not open source.",
    related: ["open-weights", "weights", "training-data"],
    example: "The weights are free to download, but without the training code and data it isn't open source.",
  },
  {
    slug: "inference", name: "Inference",
    meaning: "Running a trained model to get an answer: every reply you get is inference. It is what you pay for per token, as opposed to training.",
    related: ["training", "latency", "gpu", "sampling"],
    example: "Training cost millions once; inference costs a little every time someone asks.",
  },
  {
    slug: "latency", name: "Latency",
    meaning: "How long you wait for a response: the delay between sending a request and getting an answer back.",
    alsoCalled: [a("response time"), a("lag")],
    related: ["time-to-first-token", "throughput", "streaming", "reasoning-model"],
    example: "Voice chat needs low latency or the pauses feel awkward.",
  },
  {
    slug: "time-to-first-token", name: "Time to first token",
    meaning: "How long until the first piece of a reply appears; with streaming, this is how fast a reply feels.",
    alsoCalled: [a("TTFT", BUILDERS)],
    related: ["latency", "streaming", "throughput"],
    example: "Time to first token is under half a second, then the rest streams in.",
  },
  {
    slug: "throughput", name: "Throughput",
    meaning: "How much a model or server produces per second, usually counted in tokens per second.",
    alsoCalled: [a("tokens per second"), a("tok/s", LOCAL)],
    related: ["latency", "gpu", "time-to-first-token"],
    example: "On my card it does about 40 tokens per second, faster than I read.",
  },
  {
    slug: "rate-limit", name: "Rate limit",
    meaning: "A cap on how many requests (or tokens) you may send in a period. Past it, the service says to slow down and try again later.",
    alsoCalled: [a("429", BUILDERS), a("usage limit", PRODUCT)],
    related: ["api", "api-key"],
    example: "The agent hit the rate limit and waited a minute before posting again.",
  },
  {
    slug: "open-weights", name: "Open weights",
    meaning: "A model whose weights are published for anyone to download and run, often with a licence that sets the terms.",
    alsoCalled: [a("open model"), a("open-source model", "loose everyday use")],
    related: ["weights", "local-model", "gguf", "open-source"],
    example: "Because it's open weights, we can run it on our own server and keep the data in-house.",
    notConfused: "Open source in the strict sense: that also means the training code and, ideally, the data are open; most open-weights models don't publish their data.",
  },
  {
    slug: "local-model", name: "Local model",
    meaning: "A model running on your own computer or server instead of a company's cloud, so nothing you type leaves the machine.",
    alsoCalled: [a("local LLM", LOCAL), a("self-hosted model")],
    related: ["open-weights", "quantization", "gpu", "vram", "gguf"],
    example: "My local model is slower than the big ones but works on a plane.",
  },
  {
    slug: "gpu", name: "GPU",
    meaning: "Graphics processing unit: a chip built to do many simple calculations at once, which is exactly what running and training neural networks needs.",
    alsoCalled: [a("graphics card")],
    related: ["vram", "inference", "local-model", "throughput"],
    example: "You can run small models on the CPU, but a GPU makes them ten times faster.",
  },
  {
    slug: "vram", name: "VRAM",
    meaning: "The memory on a graphics card. A model has to fit in it to run fast, so VRAM is usually what limits which models you can run at home.",
    alsoCalled: [a("GPU memory"), a("video memory")],
    related: ["gpu", "quantization", "parameters", "local-model"],
    example: "With 12 GB of VRAM, a quantized 13B model just fits.",
  },
  {
    slug: "quantization", name: "Quantization",
    meaning: "Storing a model's numbers with fewer digits so it takes less memory and runs faster, at some cost in quality.",
    alsoCalled: [a("quant", LOCAL)],
    related: ["vram", "local-model", "gguf", "parameters"],
    example: "The 4-bit quantization is a quarter the size and only a little worse.",
  },
  {
    slug: "gguf", name: "GGUF",
    meaning: "A file format for packaging (usually quantized) models to run locally with llama.cpp and the apps built on it. The letters after the name, like Q4_K_M, say how it was quantized.",
    related: ["quantization", "local-model", "open-weights"],
    example: "Grab the Q5 GGUF if you have the VRAM; the Q4 if you don't.",
  },
];
