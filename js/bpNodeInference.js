// Node-only Basic Pitch inference. Same algorithm as vendor/basic-pitch/inference.js,
// but TensorFlow.js is injected so eval can use the npm Node build.

const OUTPUT_TO_TENSOR_NAME = {
  contours: 'Identity',
  onsets: 'Identity_2',
  frames: 'Identity_1',
};
const AUDIO_SAMPLE_RATE = 22050;
const FFT_HOP = 256;
const ANNOTATIONS_FPS = Math.floor(AUDIO_SAMPLE_RATE / FFT_HOP);
const AUDIO_WINDOW_LENGTH_SECONDS = 2;
const AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH_SECONDS - FFT_HOP;
const N_OVERLAPPING_FRAMES = 30;
const N_OVERLAP_OVER_2 = Math.floor(N_OVERLAPPING_FRAMES / 2);
const OVERLAP_LENGTH_FRAMES = N_OVERLAPPING_FRAMES * FFT_HOP;
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LENGTH_FRAMES;

export class BasicPitch {
  constructor(modelOrModelPath, tf) {
    this.tf = tf;
    this.model = typeof modelOrModelPath === 'string'
      ? tf.loadGraphModel(modelOrModelPath)
      : modelOrModelPath;
  }
  async evaluateSingleFrame(reshapedInput, batchNumber) {
    const tf = this.tf;
    const model = await this.model;
    const singleBatch = tf.slice(reshapedInput, batchNumber, 1);
    const results = model.execute(singleBatch, [
      OUTPUT_TO_TENSOR_NAME.frames,
      OUTPUT_TO_TENSOR_NAME.onsets,
      OUTPUT_TO_TENSOR_NAME.contours,
    ]);
    singleBatch.dispose();
    return [results[0], results[1], results[2]];
  }
  async prepareData(singleChannelAudioData) {
    const tf = this.tf;
    const wavSamples = tf.concat1d([
      tf.zeros([Math.floor(OVERLAP_LENGTH_FRAMES / 2)], 'float32'),
      tf.tensor(singleChannelAudioData),
    ]);
    const framed = tf.expandDims(tf.signal.frame(wavSamples, AUDIO_N_SAMPLES, HOP_SIZE, true, 0), -1);
    wavSamples.dispose();
    return [framed, singleChannelAudioData.length];
  }
  unwrapOutput(result) {
    const rawOutput = result.slice([0, N_OVERLAP_OVER_2, 0], [-1, result.shape[1] - 2 * N_OVERLAP_OVER_2, -1]);
    const outputShape = rawOutput.shape;
    const reshaped = rawOutput.reshape([outputShape[0] * outputShape[1], outputShape[2]]);
    rawOutput.dispose();
    return reshaped;
  }
  async evaluateModel(resampledBuffer, onComplete, percentCallback) {
    const tf = this.tf;
    const singleChannelAudioData = resampledBuffer instanceof Float32Array
      ? resampledBuffer
      : resampledBuffer.getChannelData(0);
    const [reshapedInput, audioOriginalLength] = await this.prepareData(singleChannelAudioData);
    const nOutputFramesOriginal = Math.floor(audioOriginalLength * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE));
    let calculatedFrames = 0;
    for (let i = 0; i < reshapedInput.shape[0]; ++i) {
      percentCallback(i / reshapedInput.shape[0]);
      const [resultingFrames, resultingOnsets, resultingContours] = await this.evaluateSingleFrame(reshapedInput, i);
      let unwrappedResultingFrames = this.unwrapOutput(resultingFrames);
      let unwrappedResultingOnsets = this.unwrapOutput(resultingOnsets);
      let unwrappedResultingContours = this.unwrapOutput(resultingContours);
      resultingFrames.dispose(); resultingOnsets.dispose(); resultingContours.dispose();
      const calculatedFramesTmp = unwrappedResultingFrames.shape[0];
      if (calculatedFrames >= nOutputFramesOriginal) {
        unwrappedResultingFrames.dispose(); unwrappedResultingOnsets.dispose(); unwrappedResultingContours.dispose();
        continue;
      }
      if (calculatedFramesTmp + calculatedFrames >= nOutputFramesOriginal) {
        const framesToOutput = nOutputFramesOriginal - calculatedFrames;
        const f = unwrappedResultingFrames.slice([0, 0], [framesToOutput, -1]);
        const o = unwrappedResultingOnsets.slice([0, 0], [framesToOutput, -1]);
        const c = unwrappedResultingContours.slice([0, 0], [framesToOutput, -1]);
        unwrappedResultingFrames.dispose(); unwrappedResultingOnsets.dispose(); unwrappedResultingContours.dispose();
        unwrappedResultingFrames = f; unwrappedResultingOnsets = o; unwrappedResultingContours = c;
      }
      calculatedFrames += unwrappedResultingFrames.shape[0];
      onComplete(await unwrappedResultingFrames.array(), await unwrappedResultingOnsets.array(), await unwrappedResultingContours.array());
      unwrappedResultingFrames.dispose(); unwrappedResultingOnsets.dispose(); unwrappedResultingContours.dispose();
    }
    reshapedInput.dispose();
    percentCallback(1.0);
  }
}
