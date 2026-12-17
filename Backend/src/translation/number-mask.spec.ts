import { fillNumbers, maskNumbers, templateFromXml } from './number-mask';

describe('number mask (ch.117)', () => {
  it('masks amounts, ranges, fractions, temperatures and sizes as one tag each', () => {
    expect(maskNumbers('1 1/2 cups sugar').numbers).toEqual(['1 1/2']);
    expect(maskNumbers('1 -2 teaspoon oil').numbers).toEqual(['1 -2']);
    expect(maskNumbers('Bake at 350°F for 25-30 minutes.').numbers).toEqual(['350°F', '25-30']);
    expect(maskNumbers('Preheat oven to 350°.').numbers).toEqual(['350°']);
    expect(maskNumbers('a 9-inch square pan').numbers).toEqual(['9-inch']);
    expect(maskNumbers('½ cup milk').numbers).toEqual(['½']);
    expect(maskNumbers('1 (20 ounce) package mix').numbers).toEqual(['1', '20']);
    expect(maskNumbers('2,400 mg').numbers).toEqual(['2,400']);
    expect(maskNumbers('1/2-3/4 bottle dressing').numbers).toEqual(['1/2-3/4']);
    expect(maskNumbers('1/8-1/4 teaspoon cayenne').numbers).toEqual(['1/8-1/4']);
    expect(maskNumbers('about 1 3 / 4 hours').numbers).toEqual(['1 3 / 4']);
    expect(maskNumbers('2 15-ounce cans').numbers).toEqual(['2', '15']);
  });

  it('leaves digits that are part of a name', () => {
    expect(maskNumbers('1 can 7up and a1 sauce').numbers).toEqual(['1']);
  });

  it('escapes XML and puts each number in its tag', () => {
    expect(maskNumbers('salt & pepper <optional> 2 eggs').xml)
      .toBe('salt &amp; pepper &lt;optional&gt; <x i="0">2</x> eggs');
  });

  it('turns the translation into a template and fills it again', () => {
    const masked = maskNumbers('1 1/2 cups sugar {fine}');
    const template = templateFromXml('<x i="0">1 1/2</x> cốc đường {mịn} &amp; muối', masked);
    expect(template).toBe('{0} cốc đường {{mịn}} & muối');
    expect(fillNumbers(template!, ['3'])).toBe('3 cốc đường {mịn} & muối');
    expect(fillNumbers(template!, masked.numbers)).toBe('1 1/2 cốc đường {mịn} & muối');
  });

  it('puts back a space the translator dropped between a number and a word', () => {
    const masked = maskNumbers('1 (20 ounce) package');
    expect(templateFromXml('<x i="0">1</x> (<x i="1">20</x>ounce) gói', masked)).toBe('{0} ({1} ounce) gói');
  });

  it('removes a temperature unit the translator added', () => {
    const masked = maskNumbers('Preheat oven to 350°.');
    expect(templateFromXml('Làm nóng lò ở <x i="0">350°</x> F.', masked)).toBe('Làm nóng lò ở {0}.');
    const withUnit = maskNumbers('Bake at 350°F.');
    expect(templateFromXml('Nướng ở <x i="0">350°F</x>.', withUnit)).toBe('Nướng ở {0}.');
  });

  it('refuses a translation with a missing, repeated, unknown, changed or foreign tag, or an added number', () => {
    const one = maskNumbers('1 cup milk');
    expect(templateFromXml('cốc sữa', one)).toBeNull();
    expect(templateFromXml('<x i="0">1</x> <x i="0">1</x>', one)).toBeNull();
    expect(templateFromXml('<x i="1">1</x>', one)).toBeNull();
    expect(templateFromXml('<x i="0">2</x> cốc sữa', one)).toBeNull();
    expect(templateFromXml('<x i="0">1</x> <b>cốc</b> sữa', one)).toBeNull();
    expect(templateFromXml('<x i="0">1</x> 1 cốc sữa', one)).toBeNull();
    expect(templateFromXml('không có số', maskNumbers('no number'))).toBe('không có số');
    expect(templateFromXml('nước 7up', maskNumbers('7up soda'))).toBe('nước 7up');
  });
});
