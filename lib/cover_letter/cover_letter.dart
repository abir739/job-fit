import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import '../ai/job_analyzer.dart';
import '../config.dart';
import '../history/history.dart';
import '../owner/owner.dart';

/// Writes a cover letter for a job saved in the history.
abstract interface class CoverLetterWriter {
  /// The letter in pieces, as the AI writes it. Cancelling the subscription
  /// stops the AI; a letter is saved on the server only when it is complete.
  Stream<String> write(int historyId);
}

/// Asks the Edge Function: POST { coverLetterFor: id, stream: true }.
/// The answer is NDJSON: {"text"} pieces, then {"done"} or {"error"}.
/// A server without streaming answers { coverLetter } at once: also accepted.
class EdgeFunctionCoverLetterWriter implements CoverLetterWriter {
  EdgeFunctionCoverLetterWriter({required this.endpoint, http.Client? client})
    : _client = client ?? http.Client();

  final Uri endpoint;
  final http.Client _client;

  /// Longest wait for the first answer, then between two pieces.
  static const firstAnswer = Duration(seconds: 100);
  static const betweenPieces = Duration(seconds: 60);

  @override
  Stream<String> write(int historyId) {
    final abort = Completer<void>();
    StreamSubscription<String>? lines;
    late final StreamController<String> out;
    out = StreamController<String>(
      onListen: () => _send(historyId, abort.future, out, (s) => lines = s),
      // Stop: end the request at once, not at the next piece.
      onCancel: () {
        if (!abort.isCompleted) abort.complete();
        return lines?.cancel();
      },
    );
    return out.stream;
  }

  Future<void> _send(
    int historyId,
    Future<void> abortTrigger,
    StreamController<String> out,
    void Function(StreamSubscription<String>) reading,
  ) async {
    void fail(Object error) {
      if (out.isClosed) return;
      out.addError(error);
      out.close();
    }

    final request =
        http.AbortableRequest('POST', endpoint, abortTrigger: abortTrigger)
          ..headers['Content-Type'] = 'application/json'
          ..body = jsonEncode({'coverLetterFor': historyId, 'stream': true});
    final http.StreamedResponse res;
    try {
      res = await _client.send(request).timeout(firstAnswer);
    } on TimeoutException {
      return fail(AnalyzerException('The AI took too long. Please try again.'));
    } catch (_) {
      return fail(AnalyzerException('Could not reach the server.'));
    }

    final type = res.headers['content-type'] ?? '';
    if (res.statusCode != 200 || !type.contains('ndjson')) {
      // An error, or the whole letter at once.
      try {
        final letter = _wholeLetter(res.statusCode, await res.stream.toBytes());
        if (!out.isClosed) {
          out.add(letter);
          await out.close();
        }
      } on AnalyzerException catch (e) {
        fail(e);
      } catch (_) {
        fail(AnalyzerException('Could not reach the server.'));
      }
      return;
    }

    final stopped = AnalyzerException(
      'The AI stopped part-way. Please try again.',
    );
    late final StreamSubscription<String> sub;
    sub = res.stream
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .timeout(betweenPieces)
        .listen(
          (line) {
            if (line.trim().isEmpty || out.isClosed) return;
            final Object? event;
            try {
              event = jsonDecode(line);
            } on FormatException {
              sub.cancel();
              return fail(stopped);
            }
            if (event is! Map) return;
            if (event['error'] case final String error) {
              sub.cancel();
              return fail(AnalyzerException(error));
            }
            if (event['text'] case final String text) out.add(text);
            if (event['done'] == true) {
              sub.cancel();
              out.close();
            }
          },
          // Timeout, lost connection: same for the user.
          onError: (Object _) => fail(stopped),
          onDone: () => fail(stopped), // ended without "done"
          cancelOnError: true,
        );
    reading(sub);
  }

  String _wholeLetter(int status, List<int> bytes) {
    final Object? body;
    try {
      body = jsonDecode(utf8.decode(bytes));
    } on FormatException {
      throw AnalyzerException('Unexpected server answer ($status).');
    }
    final letter = body is Map ? body['coverLetter'] : null;
    if (status != 200 || letter is! String) {
      final error = body is Map ? body['error'] : null;
      throw AnalyzerException(
        '${error ?? 'Server error'} ($status). Please try again.',
      );
    }
    return letter;
  }
}

/// No server (demo mode): a sample letter, word by word like the real one.
class FakeCoverLetterWriter implements CoverLetterWriter {
  const FakeCoverLetterWriter();

  static const sample =
      'Dear Hiring Team,\n\nSample cover letter: no real AI call.\n\nBest regards';

  @override
  Stream<String> write(int historyId) async* {
    for (final word in RegExp(r'\S+\s*').allMatches(sample)) {
      await Future<void>.delayed(const Duration(milliseconds: 40));
      yield word[0]!;
    }
  }
}

final coverLetterWriterProvider = Provider<CoverLetterWriter>((ref) {
  final client = ref.watch(serverClientProvider);
  if (client == null) return const FakeCoverLetterWriter(); // demo mode
  return EdgeFunctionCoverLetterWriter(
    endpoint: jobFunctionUri,
    client: client,
  );
});

/// A cover letter being written (or not yet).
@immutable
class CoverLetterState {
  const CoverLetterState({
    this.started = false,
    this.letter,
    this.writing = false,
    this.error,
    this.notice,
  });

  /// False until the first Write: the card shows the letter saved with the job.
  final bool started;
  final String? letter;
  final bool writing;
  final String? error;
  final String? notice;
}

/// Builds up the letter piece by piece; Stop keeps the previous letter.
class CoverLetterController extends Notifier<CoverLetterState> {
  CoverLetterController(this.historyId);

  final int historyId;
  StreamSubscription<String>? _writing;
  String? _previous;

  @override
  CoverLetterState build() {
    ref.onDispose(() => _writing?.cancel());
    return const CoverLetterState();
  }

  /// Starts writing; [previous] is the letter shown now (kept if stopped).
  void write({String? previous}) {
    _writing?.cancel();
    _previous = previous;
    var text = '';
    state = const CoverLetterState(started: true, letter: '', writing: true);
    _writing = ref
        .read(coverLetterWriterProvider)
        .write(historyId)
        .listen(
          (piece) {
            text += piece;
            state = CoverLetterState(
              started: true,
              letter: text,
              writing: true,
            );
          },
          onError: (Object e) {
            _writing = null;
            state = CoverLetterState(
              started: true,
              letter: _previous,
              error: '$e',
            );
          },
          onDone: () {
            _writing = null;
            state = CoverLetterState(started: true, letter: text.trim());
            ref.invalidate(historyProvider); // the server saved it with the job
          },
          cancelOnError: true,
        );
  }

  /// Stops the AI. Nothing is saved; the previous letter comes back.
  void stop() {
    _writing?.cancel();
    _writing = null;
    state = CoverLetterState(
      started: true,
      letter: _previous,
      notice: 'Stopped. Nothing was saved.',
    );
  }
}

final coverLetterProvider = NotifierProvider.autoDispose
    .family<CoverLetterController, CoverLetterState, int>(
      CoverLetterController.new,
    );
