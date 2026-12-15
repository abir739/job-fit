import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../cover_letter/cover_letter.dart';

/// "Write cover letter" button; then the letter as the AI writes it (with
/// Stop), and once done, Rewrite and Copy.
class CoverLetterCard extends ConsumerWidget {
  const CoverLetterCard({
    super.key,
    required this.historyId,
    this.initialLetter,
  });

  final int historyId;
  final String? initialLetter;

  Future<void> _copy(BuildContext context, String letter) async {
    await Clipboard.setData(ClipboardData(text: letter));
    if (context.mounted) {
      ScaffoldMessenger.maybeOf(
        context,
      )?.showSnackBar(const SnackBar(content: Text('Cover letter copied')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final text = Theme.of(context).textTheme;
    final state = ref.watch(coverLetterProvider(historyId));
    final controller = ref.read(coverLetterProvider(historyId).notifier);
    // Before the first Write: the letter saved with the job, if any.
    final letter = state.started ? state.letter : initialLetter;
    final writing = state.writing;
    final message = state.error ?? state.notice;
    void write() => controller.write(previous: letter);

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.grey.shade200),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Cover letter',
                  style: text.titleSmall?.copyWith(fontWeight: FontWeight.w600),
                ),
              ),
              if (writing)
                TextButton.icon(
                  onPressed: controller.stop,
                  icon: const Icon(Icons.stop_circle_outlined, size: 18),
                  label: const Text('Stop'),
                )
              else if (letter != null) ...[
                TextButton.icon(
                  onPressed: write,
                  icon: const Icon(Icons.refresh, size: 18),
                  label: const Text('Rewrite'),
                ),
                TextButton.icon(
                  onPressed: () => _copy(context, letter),
                  icon: const Icon(Icons.copy, size: 18),
                  label: const Text('Copy'),
                ),
              ],
            ],
          ),
          const SizedBox(height: 8),
          if (writing && (letter ?? '').isEmpty)
            const Row(
              children: [
                SizedBox.square(
                  dimension: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
                SizedBox(width: 12),
                Text('Writing your cover letter…'),
              ],
            )
          else if (letter != null) ...[
            SelectableText(letter, style: text.bodyMedium),
            if (writing) ...[
              const SizedBox(height: 8),
              const LinearProgressIndicator(minHeight: 2),
            ],
          ] else
            Align(
              alignment: Alignment.centerLeft,
              child: FilledButton.tonalIcon(
                onPressed: write,
                icon: const Icon(Icons.edit),
                label: const Text('Write cover letter'),
              ),
            ),
          if (message != null) ...[
            const SizedBox(height: 8),
            Text(
              message,
              style: TextStyle(
                color: state.error != null
                    ? Theme.of(context).colorScheme.error
                    : Colors.grey.shade700,
              ),
            ),
          ],
        ],
      ),
    );
  }
}
